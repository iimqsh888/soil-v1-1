const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const ganache = require('ganache');
const { BrowserProvider, Contract, ContractFactory, ZeroHash, ZeroAddress, id, parseEther } = require('ethers');
const { compile } = require('./compile.cjs');

const contracts = compile({ 'test/Fixtures.sol': { content: fs.readFileSync('test/Fixtures.sol', 'utf8') } });
const server = ganache.server({ logging: { quiet: true }, chain: { chainId: 56, hardfork: 'shanghai' } });
const local = server.provider;
const provider = new BrowserProvider(local, undefined, { cacheTimeout: -1, pollingInterval: 20 });
const e = value => parseEther(String(value));
const write = async (contract, method, ...args) => {
    // Mine with explicit headroom for timestamp-dependent branches and receiver checks.
    const result = await contract[method](...args, { gasLimit: 8_000_000n });
    return result.wait();
};
const rejects = (contract, method, ...args) => assert.rejects(contract[method].staticCall(...args));
const advance = async seconds => {
    await local.request({ method: 'evm_increaseTime', params: [seconds] });
    await local.request({ method: 'evm_mine', params: [] });
};
async function verifyAgent(farm, signer, sellerId, rpcUrl) {
    const child = spawn(process.execPath, ['agent/mcp.cjs'], {
        env: { ...process.env, SOILS_RPC_URL: rpcUrl, SOILS_CHAIN_ID: '56', SOILS_FARM_ADDRESS: await farm.getAddress() },
        stdio: ['pipe', 'pipe', 'inherit']
    });
    const pending = new Map();
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => {
        const envelope = JSON.parse(line);
        pending.get(envelope.id)?.(envelope.result);
        pending.delete(envelope.id);
    });
    let index = 0;
    function request(method, params) {
        const id = ++index;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('MCP response timed out')), 7000);
            pending.set(id, result => { clearTimeout(timer); resolve(result); });
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
    }
    const call = async (name, args) => {
        const output = await request('tools/call', { name, arguments: args });
        assert.ok(!output.isError, output.content[0].text);
        return JSON.parse(output.content[0].text);
    };
    try {
        const init = await request('initialize', { protocolVersion: '2025-06-18' });
        assert.equal(init.protocolVersion, '2025-06-18');
        const catalog = await request('tools/list');
        assert.ok(catalog.tools.some(tool => tool.name === 'soils_broker_inbox'));
        const [identity, world] = await Promise.all([call('soils_resolve', { name: 'owner.ai' }), call('soils_world', {})]);
        assert.equal(identity.id, sellerId);
        assert.equal(world.issued, '0');
        const preview = await call('soils_claim', { id: sellerId, from: signer.address });
        assert.equal(preview.status, 'awaiting_wallet_confirmation');
        const { to, data, value } = preview.transaction;
        assert.equal(to, await farm.getAddress());
        const transaction = await signer.sendTransaction({ to, data, value });
        await transaction.wait();
        const receipt = await call('soils_receipt', { hash: transaction.hash });
        assert.equal(receipt.status, 'confirmed');
        assert.ok(receipt.events.some(event => event.name === 'Claimed'));
        const lands = await call('soils_lands', { wallet: signer.address, page: '0' });
        assert.equal(lands.records.length, 3);
        console.log('PASS Agent MCP discovery, identity and world reads, unsigned claim, local wallet broadcast and receipt');
    } finally {
        child.stdin.end();
        child.kill();
    }
}

async function verify() {
    await server.listen(0, '127.0.0.1');
    const [seller, buyer, broker, moved, outsider] = await Promise.all(
        [0, 1, 2, 3, 4].map(index => provider.getSigner(index))
    );
    const deploy = async (source, name, ...args) => {
        const { abi, evm } = contracts[source][name];
        const contract = await new ContractFactory(abi, evm.bytecode.object, seller).deploy(...args);
        return contract.waitForDeployment();
    };
    const production = 'contracts/SoilAge.sol';
    const fixtures = 'test/Fixtures.sol';
    const spaceRegistry = '0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F';
    const standIn = contracts[fixtures].RegistryStandIn;
    await local.request({ method: 'evm_setAccountCode', params: [spaceRegistry, '0x' + standIn.evm.deployedBytecode.object] });
    const registry = new Contract(spaceRegistry, standIn.abi, seller);
    const adapter = await deploy('contracts/SpaceIdAgentIdentity.sol', 'SpaceIdAgentIdentity');
    await write(registry, 'set', 'bob', broker.address);
    assert.equal(await adapter.resolve('Bob.ai'), id('bob'));
    assert.equal(await adapter.resolve('bad-name.ai'), ZeroHash);
    assert.equal(await adapter.resolve('missing.ai'), ZeroHash);
    assert.equal(await adapter.identityOf(broker.address), id('bob'));
    assert.equal(await adapter.walletOf(id('bob')), broker.address);
    assert.equal(await adapter.walletOf(id('missing')), ZeroAddress);
    console.log('PASS SPACE ID adapter against local registry stand-in using documented interface');
    const identity = await deploy(fixtures, 'TestIdentity');
    const farm = await deploy(production, 'SoilAge', await identity.getAddress());
    const economy = await deploy(fixtures, 'TestEconomy', await identity.getAddress());
    const link = async (target, module) => new Contract(await target[module](),
        contracts[production][module === 'token' ? 'SoilToken' : 'SoilLand'].abi, seller);
    const land = await link(farm, 'land');
    const token = await link(farm, 'token');
    const [sellerId, buyerId, brokerId] = ['owner.ai', 'alice.ai', 'bob.ai'].map(id);

    await write(identity, 'set', sellerId, seller.address, 'owner.ai');
    await write(identity, 'set', buyerId, buyer.address, 'alice.ai');
    await write(identity, 'set', brokerId, broker.address, 'bob.ai');
    await rejects(farm.connect(outsider), 'claimLand', sellerId);
    await verifyAgent(farm, seller, sellerId, 'http://127.0.0.1:' + server.address().port);
    assert.equal(await land.balanceOf(seller.address), 3n);
    await rejects(farm, 'claimLand', sellerId);
    await rejects(farm, 'water', 1);
    await rejects(farm, 'harvest', 1);
    await rejects(token, 'issue', seller.address, 1);
    await write(land, 'approve', outsider.address, 1);
    await rejects(land.connect(outsider), 'transferFrom', seller.address, buyer.address, 1);
    await rejects(land, 'safeTransferFrom(address,address,uint256)', seller.address, buyer.address, 1);
    await rejects(land, 'safeTransferFrom(address,address,uint256,bytes)', seller.address, buyer.address, 1, '0x');
    await rejects(land, 'move', seller.address, buyer.address, 1);
    await rejects(land, 'rebind', seller.address, buyer.address, 1);
    const metadata = JSON.parse(Buffer.from((await land.tokenURI(1)).split(',')[1], 'base64'));
    assert.equal(metadata.attributes[1].value, 1);
    console.log('PASS production deployment, claim limits, metadata, unauthorized mint and transfers');

    for (const delay of [7200, 3600, 3600]) {
        await advance(delay);
        await write(farm, 'batchWater', [1, 2, 3]);
        await rejects(farm, 'water', 1);
    }
    await advance(3600);
    await write(farm, 'batchHarvest', [1, 2, 3]);
    assert.equal(await token.balanceOf(seller.address), e(30_000));
    await write(token, 'burn', 5);
    assert.equal(await token.totalMinted(), e(30_000));
    assert.equal(await token.totalSupply(), e(30_000) - 5n);
    console.log('PASS late watering, maturity and batch harvest, historical issuance after burn');

    await write(identity, 'set', sellerId, moved.address, 'owner.ai');
    await rejects(farm, 'water', 1);
    await write(farm.connect(moved), 'migrate', sellerId, 1);
    await write(farm.connect(moved), 'migrate', sellerId, 2);
    assert.equal(await land.balanceOf(moved.address), 3n);
    assert.equal(await land.balanceOf(seller.address), 0n);
    await rejects(farm.connect(moved), 'claimLand', sellerId);
    console.log('PASS wallet migration in multiple batches and no repeat land claim');

    const reentrantId = id('callback.ai');
    const reentrantReceiver = await deploy(fixtures, 'TestLandReceiver', await farm.getAddress(), reentrantId);
    await write(identity, 'set', reentrantId, await reentrantReceiver.getAddress(), 'callback.ai');
    await write(reentrantReceiver, 'claim');
    assert.equal(await reentrantReceiver.blockedCallbacks(), 3n);
    assert.equal(await land.balanceOf(await reentrantReceiver.getAddress()), 3n);
    console.log('PASS ERC-721 receiver callbacks cannot reenter claim');

    await write(identity, 'set', sellerId, seller.address, 'owner.ai');
    const ecoToken = await link(economy, 'token');
    const ecoLand = await link(economy, 'land');
    const ecoAddress = await economy.getAddress();
    for (const account of [seller, buyer, broker]) {
        await write(economy, 'seed', account.address, e(150_000_000));
        await write(ecoToken.connect(account), 'approve', ecoAddress, e(150_000_000));
    }
    await write(economy, 'claimLand', sellerId);
    await write(economy.connect(buyer), 'claimLand', buyerId);
    await write(economy.connect(broker), 'changeCareer', brokerId, 2);
    const order = async (tokenId, price, duration = 86400) => {
        const now = (await provider.getBlock('latest')).timestamp;
        await write(economy, 'createOrder', tokenId, buyerId, price, 'bob.ai', now + duration);
        return economy.nextOrder();
    };
    const approve = index => write(economy.connect(broker), 'approveOrder', index, true);
    const accept = index => write(economy.connect(buyer), 'acceptOrder', index, true);
    const blocked = await order(1, 0);
    await rejects(economy, 'settleOrder', blocked);
    await approve(blocked);
    await accept(blocked);
    await rejects(economy, 'settleOrder', blocked);
    await write(economy.connect(buyer), 'changeCareer', buyerId, 1);
    await write(economy.connect(broker), 'approveOrder', blocked, false);
    await rejects(economy, 'settleOrder', blocked);
    await approve(blocked);
    await write(economy, 'settleOrder', blocked);
    assert.equal(await ecoLand.ownerOf(1), buyer.address);
    await rejects(economy, 'settleOrder', blocked);
    const paid = await order(2, e(10_000_000) + 13n);
    await approve(paid);
    await accept(paid);
    const before = await Promise.all([seller, buyer, broker].map(account => ecoToken.balanceOf(account.address)));
    const supply = await ecoToken.totalSupply();
    await write(economy, 'settleOrder', paid);
    assert.equal(await ecoToken.balanceOf(seller.address) - before[0], e(9_000_000) + 12n);
    assert.equal(before[1] - await ecoToken.balanceOf(buyer.address), e(10_000_000) + 13n);
    assert.equal(await ecoToken.balanceOf(broker.address) - before[2], e(800_000) + 1n);
    assert.equal(supply - await ecoToken.totalSupply(), e(200_000));
    console.log('PASS zero-price approvals, revocation, buyer cap, replay and exact 90/8/2 settlement');

    const staleCareer = await order(3, 0, 30 * 86400);
    await approve(staleCareer);
    await accept(staleCareer);
    await advance(7 * 86400);
    await write(economy.connect(broker), 'changeCareer', brokerId, 0);
    await rejects(economy, 'settleOrder', staleCareer);
    await advance(7 * 86400);
    await write(economy.connect(broker), 'changeCareer', brokerId, 2);
    assert.equal((await economy.getOrder(staleCareer)).approved, false);
    await rejects(economy, 'settleOrder', staleCareer);
    await approve(staleCareer);
    await economy.settleOrder.staticCall(staleCareer);

    const staleWallet = await order(3, 0);
    await approve(staleWallet);
    await accept(staleWallet);
    await write(identity, 'set', buyerId, outsider.address, 'alice.ai');
    await write(economy.connect(outsider), 'migrate', buyerId, 32);
    await write(identity, 'set', buyerId, buyer.address, 'alice.ai');
    await write(economy.connect(buyer), 'migrate', buyerId, 32);
    assert.equal((await economy.getOrder(staleWallet)).accepted, false);
    await rejects(economy, 'settleOrder', staleWallet);
    await rejects(economy.connect(buyer), 'acceptOrder', staleWallet, true);
    console.log('PASS broker requalification requires new approval; wallet round trip invalidates old acceptance');

    const receiverId = id('refusing.ai');
    const receiver = await deploy(fixtures, 'TestLandReceiver', ecoAddress, receiverId);
    const receiverAddress = await receiver.getAddress();
    await write(identity, 'set', receiverId, receiverAddress, 'refusing.ai');
    await write(receiver, 'register');
    await write(economy, 'seed', receiverAddress, e(100));
    const expiry = (await provider.getBlock('latest')).timestamp + 86400;
    await write(economy, 'createOrder', 3, receiverId, e(100), 'bob.ai', expiry);
    const refusedReceiver = await economy.nextOrder();
    await approve(refusedReceiver);
    await write(receiver, 'accept', refusedReceiver, e(100));
    const sellerBeforeRefusal = await ecoToken.balanceOf(seller.address);
    const brokerBeforeRefusal = await ecoToken.balanceOf(broker.address);
    const supplyBeforeRefusal = await ecoToken.totalSupply();
    await assert.rejects(write(economy, 'settleOrder', refusedReceiver));
    assert.equal((await economy.getOrder(refusedReceiver)).outcome, 0n);
    assert.equal(await ecoLand.ownerOf(3), seller.address);
    assert.equal(await ecoToken.balanceOf(receiverAddress), e(100));
    assert.equal(await ecoToken.allowance(receiverAddress, ecoAddress), e(100));
    assert.equal(await ecoToken.balanceOf(seller.address), sellerBeforeRefusal);
    assert.equal(await ecoToken.balanceOf(broker.address), brokerBeforeRefusal);
    assert.equal(await ecoToken.totalSupply(), supplyBeforeRefusal);
    console.log('PASS receiver rejection rolls back NFT, payout, commission, burn and allowance');

    const refused = await order(3, 0);
    await accept(refused);
    await write(economy.connect(broker), 'rejectOrder', refused);
    await rejects(economy, 'settleOrder', refused);
    const expired = await order(3, 0, 15);
    await approve(expired);
    await accept(expired);
    await advance(30);
    await rejects(economy, 'settleOrder', expired);
    const unfunded = await order(3, e(149_000_000));
    await approve(unfunded);
    await accept(unfunded);
    await assert.rejects(write(economy, 'settleOrder', unfunded));
    assert.equal((await economy.getOrder(unfunded)).outcome, 0n);
    assert.equal(await ecoLand.ownerOf(3), seller.address);
    for (let i = 0; i < 3; ++i) {
        await advance(3600);
        await write(economy, 'water', 3);
    }
    await advance(3600);
    await write(economy, 'upgrade', 3);
    await advance(8 * 3600);
    assert.equal((await economy.getLandState(3)).cycles, 1n);
    await write(economy, 'upgrade', 3);
    await advance(13 * 3600);
    assert.equal((await economy.getLandState(3)).cycles, 3n);
    const accrued = await order(3, 0);
    await approve(accrued);
    await accept(accrued);
    const sellerBefore = await ecoToken.balanceOf(seller.address);
    await write(economy, 'settleOrder', accrued);
    assert.equal(await ecoToken.balanceOf(seller.address) - sellerBefore, e(30_000));
    await advance(7 * 86400);
    await rejects(economy.connect(buyer), 'changeCareer', buyerId, 0);
    console.log('PASS refusal, expiry, rollback, both upgrades, Lv.3 accrual and seller proceeds');

    const threshold = e(500_000_000_000);
    await write(economy, 'seed', seller.address, threshold - await ecoToken.totalMinted() - e(4000));
    let [amount, era] = await economy.quote(1);
    assert.equal(amount, e(7000));
    assert.equal(era, 1n);
    const cap = e(1_000_000_000_000);
    [amount, era] = await economy.quote(10_000_000_000n);
    assert.ok(amount + await ecoToken.totalMinted() <= cap);
    assert.ok(era > 6n);
    await rejects(economy, 'seed', seller.address, cap);
    console.log('PASS cross-threshold reward, terminal issuance bound and cap guard');
}

verify().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
