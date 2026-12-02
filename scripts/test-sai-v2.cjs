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
    assert.equal(await sai.symbol(), 'SAI');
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

    for (let step = 0; step < 3; step++) {
        await advance(3600);
        await write(farm, 'water', 4);
    }
    await advance(3600);
    await write(farm, 'harvest', 4);
    assert.equal(await sai.balanceOf(seller.address), e(10_000));
    assert.equal(await sai.totalMinted(), e(10_000));
    console.log('PASS bought land produces exactly 10,000 SAI per initial complete cycle');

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
}

test().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => local.disconnect());
