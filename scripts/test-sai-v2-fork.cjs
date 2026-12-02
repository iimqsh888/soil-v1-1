const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { Contract, ContractFactory, FetchRequest, JsonRpcProvider, JsonRpcSigner, ZeroAddress, id, parseEther } = require('ethers');
const { compile } = require('./compile.cjs');

const source = 'contracts/SoilAgeV2.sol';
const output = compile({ [source]: { content: fs.readFileSync(path.join(__dirname, '..', source), 'utf8') } });
const artifact = output[source].SoilAgeV2;
const registry = '0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F';
const payments = [
    { name: 'AGC', address: '0x63dea5acdbe1f27c968907d08610a5f0a0284ba6', funder: process.env.SOILS_AGC_FUNDING_WALLET || '0xadf471da503c9be8d6b51b22a142747216da94a5', kind: 1n },
    { name: 'JAGENT', address: '0xcb478eeb24c01697756917ae97e732353175a8a9', funder: '0x13062d4e0416e8978722b2882a05af3e0c09a843', kind: 2n }
];
const upstream = new FetchRequest(process.env.SOILS_IDENTITY_FORK_RPC || 'https://bsc-dataseed1.bnbchain.org');
upstream.timeout = 25_000;
const rpc = new JsonRpcProvider(upstream, undefined, { batchMaxCount: 1 });
const zero = '0x' + '00'.repeat(32);
const e = parseEther;
const erc20 = [
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function balanceOf(address) view returns (uint256)',
    'function transfer(address,uint256) returns (bool)',
    'function approve(address,uint256) returns (bool)'
];
const write = async (c, method, ...args) => (await c[method](...args)).wait();

async function test() {
    let anvil, provider, bridge;
    try {
        assert.equal((await rpc.getNetwork()).chainId, 56n);
        const forkBlock = process.env.SOILS_FORK_BLOCK;
        const block = forkBlock ? Number(forkBlock) : await rpc.getBlockNumber();
        assert.ok(Number.isSafeInteger(block) && block > 0, 'Invalid fork block');
        const agentRegistry = new Contract(registry, ['function ownerOfHandle(string) view returns (address)'], rpc);
        const handle = process.env.SOILS_IDENTITY_SAMPLE_HANDLE || 'alice';
        const wallet = await agentRegistry.ownerOfHandle(handle, { blockTag: block });
        assert.notEqual(wallet, ZeroAddress);
        assert.equal(await rpc.getCode(wallet, block), '0x', 'sample identity must be an EOA');
        console.log('BSC fork block', block);

        // Forward historical reads only. Transactions are executed by the isolated local fork.
        bridge = createServer(async (req, res) => {
            try {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                const read = async item => {
                    if (!/^(eth_(get\w+|call|chainId|blockNumber|estimateGas|feeHistory)|net_version|web3_clientVersion)$/.test(item.method)) {
                        throw new Error('RPC method is not read-only: ' + item.method);
                    }
                    return { jsonrpc: '2.0', id: item.id, result: await rpc.send(item.method, item.params ?? []) };
                };
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify(Array.isArray(payload) ? await Promise.all(payload.map(read)) : await read(payload)));
            } catch (error) {
                res.statusCode = 502;
                res.end(error.shortMessage ?? error.message);
            }
        });
        const listen = server => new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => resolve(server.address().port));
        });
        const bridgePort = await listen(bridge);
        const portProbe = createServer();
        const port = await listen(portProbe);
        await new Promise(resolve => portProbe.close(resolve));
        anvil = spawn(process.env.SOILS_ANVIL || 'anvil', [
            '--host', '127.0.0.1', '--port', String(port), '--chain-id', '56', '--hardfork', 'prague',
            '--fork-url', 'http://127.0.0.1:' + bridgePort, '--fork-block-number', String(block)
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        let forkError = '';
        anvil.stderr.on('data', chunk => { forkError += chunk.toString(); });
        anvil.on('error', error => { forkError += error.message; });
        const url = 'http://127.0.0.1:' + port;
        let listening = false;
        for (let attempt = 0; attempt < 100 && anvil.exitCode === null && !forkError; ++attempt) {
            try {
                const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) });
                listening = (await response.json()).result === '0x38';
                if (listening) break;
            } catch {}
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (!listening) throw new Error('Anvil fork did not start: ' + forkError);
        provider = new JsonRpcProvider(url, 56, { cacheTimeout: -1, pollingInterval: 100 });
        const deployer = await provider.getSigner(0);
        for (const address of [wallet, ...payments.map(p => p.funder)]) {
            await provider.send('anvil_impersonateAccount', [address]);
            await provider.send('anvil_setBalance', [address, '0x56bc75e2d63100000']);
        }
        const farm = await new ContractFactory(artifact.abi, artifact.evm.bytecode.object, deployer).deploy();
        await farm.waitForDeployment();
        const buyer = new JsonRpcSigner(provider, wallet);
        const buy = farm.connect(buyer);
        const buyerId = id(handle);
        const treasury = await farm.treasury();
        assert.equal(treasury.toLowerCase(), '0xbc7ec72f39dbc3e76b74b9466ff7d2f8d390885f');
        assert.equal(await farm.resolve(handle + '.ai'), buyerId);
        assert.notEqual(buyerId, zero);
        await write(buy, 'claimLand', buyerId);
        const land = new Contract(await farm.land(), output[source].SaiLand.abi, provider);
        assert.equal(await land.balanceOf(wallet), 3n);
        const deadline = (await provider.getBlock('latest')).timestamp + 86400;
        const failures = [];
        let bought = 0;

        for (const entry of payments) {
            let phase = 'load and fund';
            try {
                const token = new Contract(entry.address, erc20, provider);
                assert.equal(await token.symbol(), entry.name);
                assert.equal(await token.decimals(), 18n);
                const price = await farm.landPrices(entry.address);
                assert.ok(await token.balanceOf(entry.funder) >= 2n * price, 'fixture wallet balance too low');
                // Real token holders are impersonated only on the local fork to seed the test buyer.
                const funder = new JsonRpcSigner(provider, entry.funder);
                await write(token.connect(funder), 'transfer', wallet, 2n * price);
                assert.ok(await token.balanceOf(wallet) >= price, 'test funding received less than the land price');
                phase = 'approve';
                await write(token.connect(buyer), 'approve', farm.target, price);

                phase = 'buy';
                const treasuryBefore = await token.balanceOf(treasury);
                const buyerBefore = await token.balanceOf(wallet);
                const countBefore = await land.balanceOf(wallet);
                try {
                    await buy.buyLand.staticCall(buyerId, entry.address, price, deadline);
                } catch (error) {
                    assert.equal(await land.balanceOf(wallet), countBefore);
                    assert.equal(await token.balanceOf(treasury), treasuryBefore);
                    assert.equal(await farm.unlockedLandTypes(buyerId, entry.kind), false);
                    throw error;
                }
                await write(buy, 'buyLand', buyerId, entry.address, price, deadline);
                const plot = await farm.nextLand();
                assert.equal(await land.ownerOf(plot), wallet);
                assert.equal(await farm.landTypes(plot), entry.kind);
                assert.equal(await token.balanceOf(treasury) - treasuryBefore, price);
                assert.equal(buyerBefore - await token.balanceOf(wallet), price);
                await assert.rejects(buy.buyLand.staticCall(buyerId, entry.address, price, deadline),
                    error => error.revert?.name === 'LandTypeAlreadyUnlocked');
                ++bought;
                console.log('PASS', entry.name, 'exact treasury receipt, new matching soil type, duplicate rejected');
            } catch (error) {
                failures.push(entry.name);
                console.error('FAIL', entry.name, phase, error.revert?.name || error.info?.error?.message || error.shortMessage || error.message);
            }
        }
        const bnb = e('0.002');
        const balanceBefore = await provider.getBalance(treasury);
        await write(buy, 'buyLand', buyerId, ZeroAddress, bnb, deadline, { value: bnb });
        assert.equal(await provider.getBalance(treasury) - balanceBefore, bnb);
        const plot = await farm.nextLand();
        assert.equal(await farm.landTypes(plot), 3n);
        assert.equal(await land.balanceOf(wallet), 4n + BigInt(bought));
        await assert.rejects(buy.buyLand.staticCall(buyerId, ZeroAddress, bnb, deadline, { value: bnb }),
            error => error.revert?.name === 'LandTypeAlreadyUnlocked');
        console.log('PASS BNB exact treasury receipt, matching soil type, duplicate rejected');
        assert.deepEqual(failures, [], 'one or more real token purchase paths failed');
    } finally {
        if (provider) provider.destroy();
        if (anvil) anvil.kill();
        if (bridge) bridge.close();
        rpc.destroy();
    }
}
test().catch(error => {
    console.error(error.shortMessage ?? error.message);
    process.exitCode = 1;
});
