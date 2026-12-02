const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ganache = require('ganache');
const { BrowserProvider, Contract, ContractFactory, ZeroAddress, id, parseEther } = require('ethers');
const { compile } = require('./compile.cjs');

const production = 'contracts/SoilAgeV2.sol';
const fixtures = 'test/SaiV2Fixtures.sol';
const output = compile(Object.fromEntries([production, fixtures].map(file =>
    [file, { content: fs.readFileSync(path.join(__dirname, '..', file), 'utf8') }])));
const local = ganache.provider({
    chain: { chainId: 56, hardfork: 'shanghai' },
    logging: { quiet: true }
});
const provider = new BrowserProvider(local, undefined, { cacheTimeout: -1, pollingInterval: 20 });
const e = value => parseEther(String(value));
const write = async (contract, method, ...args) => (await contract[method](...args)).wait();
const rejects = (contract, method, ...args) => assert.rejects(contract[method].staticCall(...args));
const advance = async seconds => {
    await local.request({ method: 'evm_increaseTime', params: [seconds] });
    await local.request({ method: 'evm_mine', params: [] });
};

async function test() {
    const [seller, buyer, broker, ops] = await Promise.all([0, 1, 2, 3].map(i => provider.getSigner(i)));
    const deploy = async (name, ...args) => {
        const contract = output[fixtures][name];
        const deployed = await new ContractFactory(contract.abi, contract.evm.bytecode.object, seller).deploy(...args);
        return deployed.waitForDeployment();
    };
    const adapter = await deploy('V2IdentityMock');
    const agc = await deploy('V2PaymentMock');
    const jagent = await deploy('V2PaymentMock');
    const farm = await deploy('SaiV2Harness', adapter.target, ops.address, agc.target, jagent.target);
    const sai = new Contract(await farm.token(), output[production].SaiToken.abi, seller);
    const land = new Contract(await farm.land(), output[production].SaiLand.abi, seller);
    assert.equal(await sai.symbol(), 'SOIL');
    assert.equal(await sai.totalSupply(), 0n);
    assert.equal(await farm.BASE(), e(10_000));
    assert.equal(await farm.HOLDING_LIMIT(), 6n);
    assert.equal(await farm.landPrices(agc.target), e(380_000));
    assert.equal(await farm.landPrices(jagent.target), e(1_600_000));
    assert.equal(await farm.landPrices(ZeroAddress), e('0.002'));

    const [sellerId, buyerId, brokerId] = ['seller.ai', 'buyer.ai', 'broker.ai'].map(id);
    await write(adapter, 'set', sellerId, seller.address, 'seller.ai');
    await write(adapter, 'set', buyerId, buyer.address, 'buyer.ai');
    await write(adapter, 'set', brokerId, broker.address, 'broker.ai');
    const expires = (await provider.getBlock('latest')).timestamp + 86400;

    await rejects(farm, 'buyLand', sellerId, ZeroAddress, e('0.002'), expires, { value: e('0.002') });
    await write(farm, 'claimLand', sellerId);
    await rejects(farm, 'claimLand', sellerId);
    await rejects(farm.connect(buyer), 'claimLand', sellerId);
    assert.equal(await land.balanceOf(seller.address), 3n);

    for (const [payment, price] of [[agc, e(380_000)], [jagent, e(1_600_000)]]) {
        await write(payment, 'mint', seller.address, price);
        await write(payment, 'approve', farm.target, price);
        await write(farm, 'buyLand', sellerId, payment.target, price, expires);
        assert.equal(await payment.balanceOf(ops.address), price);
    }
    assert.equal(await farm.landTypes(3), 0n);
    assert.equal(await farm.landTypes(4), 1n);
    assert.equal(await farm.landTypes(5), 2n);
    assert.equal(await farm.unlockedLandTypes(sellerId, 1), true);
    assert.equal(await farm.unlockedLandTypes(sellerId, 2), true);
    await assert.rejects(farm.buyLand.staticCall(sellerId, agc.target, e(380_000), expires),
        error => error.revert?.name === 'LandTypeAlreadyUnlocked');
    const native = e('0.002');
    const beforeNative = await provider.getBalance(ops.address);
    await rejects(farm, 'buyLand', sellerId, ZeroAddress, native, expires, { value: native - 1n });
    await write(farm, 'buyLand', sellerId, ZeroAddress, native, expires, { value: native });
    assert.equal(await provider.getBalance(ops.address) - beforeNative, native);
    assert.equal(await land.balanceOf(seller.address), 6n);
    assert.equal(await farm.landTypes(6), 3n);
    assert.equal(await farm.unlockedLandTypes(sellerId, 3), true);
    const metadata = JSON.parse(Buffer.from((await land.tokenURI(4)).split(',')[1], 'base64'));
    assert.equal(metadata.attributes.find(item => item.trait_type === 'LandType').value, 'AGC');
    await rejects(farm, 'buyLand', sellerId, ZeroAddress, native, expires, { value: native });
    console.log('PASS free claim, unique AGC/JAGENT/BNB unlocks, metadata and exact treasury receipts');

    await rejects(farm, 'setLandPrice', agc.target, e(1));
    await write(farm.connect(ops), 'setLandPrice', agc.target, e(100));
    await write(farm.connect(buyer), 'claimLand', buyerId);
    await write(agc, 'mint', buyer.address, e(100));
    await write(agc.connect(buyer), 'approve', farm.target, e(100));
    await rejects(farm.connect(buyer), 'buyLand', buyerId, agc.target, e(380_000), expires);
    await write(agc, 'setFee');
    await rejects(farm.connect(buyer), 'buyLand', buyerId, agc.target, e(100), expires);
    assert.equal(await land.balanceOf(buyer.address), 3n);
    assert.equal(await farm.unlockedLandTypes(buyerId, 1), false);
    assert.equal(await agc.balanceOf(buyer.address), e(100));
    await write(farm.connect(ops), 'setLandPrice', agc.target, 0);
    await rejects(farm.connect(buyer), 'buyLand', buyerId, agc.target, 0, expires);
    console.log('PASS price authorization, stale quote, underpayment, transfer fee rejection and pause');

    const delegate = farm.connect(broker);
    await assert.rejects(delegate.waterFor.staticCall(sellerId, [4]),
        error => error.revert?.name === 'InvalidFarmDelegate');
    const grantEnd = (await provider.getBlock('latest')).timestamp + 5 * 3600;
    await write(farm, 'setFarmDelegate', sellerId, broker.address, grantEnd);
    await advance(3600);
    await rejects(delegate, 'waterFor', sellerId, [4]);
    await advance(3600);
    await assert.rejects(delegate.waterFor.staticCall(sellerId, [4, 7]),
        error => error.revert?.name === 'InvalidIdentity');
    await write(delegate, 'waterFor', sellerId, [4]);
    await rejects(delegate, 'waterFor', sellerId, [4]);
    await advance(3600);
    await rejects(delegate, 'harvestFor', sellerId, [4]);
    await advance(3600);
    await assert.rejects(delegate.harvestFor.staticCall(sellerId, [4, 7]),
        error => error.revert?.name === 'InvalidIdentity');
    await write(delegate, 'harvestFor', sellerId, [4]);
    assert.equal(await sai.balanceOf(broker.address), 0n);
    await write(farm, 'setFarmDelegate', sellerId, ZeroAddress, 0);
    for (const method of ['waterFor', 'harvestFor']) {
        await assert.rejects(delegate[method].staticCall(sellerId, [4]),
            error => error.revert?.name === 'InvalidFarmDelegate');
    }
    const shortGrant = (await provider.getBlock('latest')).timestamp + 10;
    await write(farm, 'setFarmDelegate', sellerId, broker.address, shortGrant);
    await advance(11);
    await assert.rejects(delegate.waterFor.staticCall(sellerId, [5]),
        error => error.revert?.name === 'InvalidFarmDelegate');
    assert.equal(await sai.balanceOf(seller.address), e(10_000));
    assert.equal(await sai.totalMinted(), e(10_000));
    console.log('PASS Agent watering and harvesting, timing, plot isolation, payout, revocation and expiry');

    await write(farm, 'seedSai', broker.address, e(10_000_000));
    await write(sai.connect(broker), 'approve', farm.target, e(10_000_000));
    await write(farm.connect(broker), 'changeCareer', brokerId, 2);
    const price = e(100);
    await write(farm, 'seedSai', buyer.address, price);
    await write(sai.connect(buyer), 'approve', farm.target, price);
    await write(farm, 'createOrder', 4, buyerId, price, 'broker.ai', expires);
    const order = await farm.nextOrder();
    await write(farm.connect(broker), 'approveOrder', order, true);
    await write(farm.connect(buyer), 'acceptOrder', order, true);
    const supply = await sai.totalSupply();
    await write(farm, 'settleOrder', order);
    assert.equal(await land.ownerOf(4), buyer.address);
    assert.equal(await farm.landTypes(4), 1n);
    assert.equal(await farm.unlockedLandTypes(sellerId, 1), true);
    await assert.rejects(farm.buyLand.staticCall(sellerId, agc.target, e(380_000), expires),
        error => error.revert?.name === 'LandTypeAlreadyUnlocked');
    assert.equal(await sai.balanceOf(seller.address), e(10_090));
    assert.equal(await sai.balanceOf(broker.address), e(8));
    assert.equal(await sai.balanceOf(ops.address), e(2));
    assert.equal(await sai.totalSupply(), supply);
    console.log('PASS secondary trade sends 90/8/2 to seller/broker/treasury and keeps total supply');

    await write(farm, 'water', 5);
    await advance(2 * 3600);
    await write(farm, 'seedSai', seller.address, e(6_000_000));
    await write(sai, 'approve', farm.target, e(1_000_000));
    await write(farm, 'upgrade', 5);
    assert.equal(await farm.landLevel(5), 2n);
    await advance(4 * 3600);
    await write(sai, 'approve', farm.target, e(5_000_000) - 1n);
    await rejects(farm, 'upgrade', 5);
    assert.equal(await farm.landLevel(5), 2n);
    await write(sai, 'approve', farm.target, e(5_000_000));
    const beforeLv3 = await farm.getEmissionState();
    await write(farm, 'upgrade', 5);
    const afterLv3 = await farm.getEmissionState();
    assert.equal(await farm.landLevel(5), 3n);
    assert.equal(afterLv3.burned - beforeLv3.burned, e(5_000_000));
    assert.equal(afterLv3.issued - beforeLv3.issued, e(10_000));
    console.log('PASS Lv.3 requires and burns exactly 5,000,000 SOIL');

}

test().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => local.disconnect());
