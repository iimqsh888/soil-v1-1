const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const readline = require('node:readline');
const { Contract, JsonRpcProvider, ZeroAddress, ZeroHash, id: hashHandle, getAddress, toQuantity, formatEther } = require('ethers');
const schema = require('./tools.json');
const deployment = require('./deployment.json');
const abi = name => require('./abi/' + name + '.json');
const string = description => ({ type: 'string', description });
const tools = schema.tools.map(tool => {
    const read = ['view', 'pure'].includes(tool.mutability);
    const inputSchema = structuredClone(tool.inputSchema);
    if (!read) {
        inputSchema.properties.from = string('Connected wallet that will send the transaction.');
        inputSchema.required.push('from');
        if (['upgrade', 'batch_upgrade', 'profession', 'settle', 'buy_land'].includes(tool.name)) {
            inputSchema.properties.maxSpendWei = string('User-authorized payment spending limit in 18-decimal smallest units.');
        }
    }
    return { name: 'soils_' + tool.name, method: tool.method, description: read
        ? 'Read Soil Age chain state using ' + tool.method
        : 'Simulate ' + tool.method + ' and prepare an unsigned transaction for wallet confirmation.',
        inputSchema, annotations: { readOnlyHint: true }, mode: read ? 'read' : 'prepare' };
});
const extra = (name, description, properties) => ({
    name: 'soils_' + name, description, annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
});
tools.push(
    extra('resolve', 'Resolve a .ai name to the stable Agent ID for use in SOILS.', { name: string('Exact .ai name') }),
    extra('lands', 'Read one page of 24 owned lands with production state.', { wallet: string('Wallet address'), page: string('Zero-based page') }),
    extra('broker_inbox', 'Read a bounded page of broker requests and their current order state.', {
        id: string('Stable broker Agent ID'), startBlock: string('Start block number'), endBlock: string('End block or latest, up to 2,000 blocks after the start')
    }),
    extra('receipt', 'Confirm inclusion and show decoded SOILS events.', { hash: string('Transaction hash') })
);

const panelUri = 'ui://soils/farm.html';
const panelResource = { uri: panelUri, name: 'SOILS 土壤纪元', mimeType: 'text/html;profile=mcp-app' };
const panelTool = extra('panel', 'Show the interactive Soil Age card for a public BSC wallet address.', { wallet: string('Public BSC wallet address') });
panelTool._meta = { ui: { resourceUri: panelUri } };
tools.push(panelTool);

async function context() {
    const config = {
        rpc: process.env.SOILS_RPC_URL || deployment.rpcUrl,
        chain: process.env.SOILS_CHAIN_ID || deployment.chainId,
        address: process.env.SOILS_FARM_ADDRESS || deployment.soilAge
    };
    if (!config.rpc || !config.chain || !config.address) throw new Error('未配置 SOILS 链上部署。');
    const provider = new JsonRpcProvider(config.rpc);
    const network = await provider.getNetwork();
    if (network.chainId !== BigInt(config.chain)) throw new Error('RPC chain ID 与部署配置不一致。');
    const farm = new Contract(getAddress(config.address), abi('SoilAge'), provider);
    const [tokenAddress, landAddress, identityAddress] = await Promise.all([farm.token(), farm.land(), farm.identity()]);
    const registry = network.chainId === 56n ? new Contract('0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F',
        ['function handleOf(address) view returns (string)'], provider) : null;
    return { provider, farm, registry, chainId: network.chainId,
        token: new Contract(tokenAddress, abi('SoilToken'), provider),
        land: new Contract(landAddress, abi('SoilLand'), provider),
        identity: new Contract(identityAddress, abi('IAgentIdentity'), provider) };
}

const amount = (args, key) => {
    if (typeof args[key] !== 'string' || !/^\d+$/.test(args[key])) throw new Error('请输入以整数最小单位表示的 ' + key);
    return BigInt(args[key]);
};

async function prepare(tool, args, { provider, farm, token, chainId }) {
    const from = getAddress(args.from);
    const fragment = farm.interface.getFunction(tool.method);
    const values = fragment.inputs.map((input, i) => args[input.name || 'arg' + i]);
    let spend = 0n;
    if (tool.method === 'changeCareer') spend = [0n, 5_000_000n, 10_000_000n][Number(args.career)] * 10n ** 18n;
    if (['upgrade', 'batchUpgrade'].includes(tool.method)) {
        const ids = tool.method === 'upgrade' ? values : values[0];
        if (!ids.length || ids.length > 32) throw new Error('每批可选择 1–32 块土地。');
        const states = await Promise.all(ids.map(id => farm.getLandState(id)));
        for (const state of states) {
            if (!state.cycles || state.plot.level === 3n) throw new Error('升级须在可收获周期边界。');
            spend += (state.plot.level === 1n ? 1_000_000n : 5_000_000n) * 10n ** 18n;
        }
    }
    if (tool.method === 'settleOrder') {
        const order = await farm.getOrder(values[0]);
        if (getAddress(order.buyerWallet) === from) spend = order.price;
    }
    let payment = token;
    let symbol = 'SOIL';
    let value = 0n;
    if (tool.method === 'buyLand') {
        const asset = getAddress(values[1]);
        const price = BigInt(values[2]);
        if (price === 0n || price !== await farm.landPrices(asset)) throw new Error('链上报价已变化或购买已暂停。');
        if (asset === ZeroAddress) {
            value = price;
            symbol = 'BNB';
        } else {
            const [agc, jagent] = await Promise.all([farm.agcAsset(), farm.jagentAsset()]);
            if (asset !== agc && asset !== jagent) throw new Error('不支持该支付代币。');
            symbol = asset === agc ? 'AGC' : 'JAGENT';
            payment = new Contract(asset, token.interface, provider);
            spend = price;
        }
    }
    if (spend + value > 0n && spend + value > amount(args, 'maxSpendWei')) throw new Error('所需金额超出用户授权上限。');
    const allowance = spend ? await payment.allowance(from, farm.target) : 0n;
    if (spend && await payment.balanceOf(from) < spend) throw new Error(symbol + ' 余额不足。');
    const approval = allowance < spend;
    const to = approval ? payment.target : farm.target;
    const data = approval ? payment.interface.encodeFunctionData('approve', [farm.target, spend])
        : farm.interface.encodeFunctionData(fragment, values);
    const unsigned = { from, to, data, value: toQuantity(value) };
    try {
        await provider.call(unsigned);
        const gas = await provider.estimateGas(unsigned);
        return { status: approval ? 'approval_required' : 'awaiting_wallet_confirmation',
            action: approval ? 'approve exact ' + symbol + ' allowance, then prepare again after confirmation' : tool.method,
            paymentAsset: symbol, paymentAmount: formatEther(spend + value), transaction: { ...unsigned, chainId: toQuantity(chainId), gas: toQuantity(gas) } };
    } catch (error) {
        const data = typeof error.data === 'string' && error.data;
        const decoded = data && [farm, token].map(contract => {
            try { return contract.interface.parseError(data)?.name; } catch { return undefined; }
        }).find(Boolean);
        throw new Error(decoded || error.shortMessage || '链上模拟失败。');
    }
}

async function displayName(registry, wallet, identityId) {
    if (!registry || !wallet) return null;
    try {
        const handle = await registry.handleOf(wallet);
        return /^[a-z0-9]+$/.test(handle) && (!identityId || hashHandle(handle) === identityId)
            ? handle + '.ai' : null;
    } catch {
        return null;
    }
}

async function orderNames(registry, order) {
    const [sellerName, buyerName, brokerName] = await Promise.all([
        displayName(registry, order.sellerWallet, order.seller),
        displayName(registry, order.buyerWallet, order.buyer),
        displayName(registry, order.brokerWallet, order.broker)
    ]);
    return { ...order, sellerName, buyerName, brokerName };
}

async function invoke(tool, args, ctx = null) {
    ctx ??= await context();
    const { farm, provider, land, identity, registry } = ctx;
    if (tool.mode === 'prepare') return prepare(tool, args, ctx);
    if (tool.mode === 'read') {
        const fragment = farm.interface.getFunction(tool.method);
        const result = await farm[tool.method](...fragment.inputs.map((input, i) => args[input.name || 'arg' + i]));
        const output = typeof result?.toObject === 'function' ? result.toObject(true) : result;
        if (tool.method === 'getOrder' && output.tokenId !== 0n) return orderNames(registry, output);
        if (tool.method === 'profiles') {
            return { ...output, displayName: await displayName(registry, output.wallet, args[fragment.inputs[0].name || 'arg0']) };
        }
        return output;
    }
    if (tool.name === 'soils_resolve') {
        if (!args.name.endsWith('.ai')) throw new Error('请输入 .ai 名称。');
        const id = await identity.resolve(args.name);
        return { name: args.name, id: id === ZeroHash ? null : id };
    }
    if (tool.name === 'soils_lands') {
        const wallet = getAddress(args.wallet);
        const count = await land.balanceOf(wallet);
        const start = 24n * amount(args, 'page');
        const length = start >= count ? 0 : Number(count - start > 24n ? 24n : count - start);
        const records = await Promise.all(Array.from({ length }, async (_, index) => {
            const id = await land.tokenOfOwnerByIndex(wallet, start + BigInt(index));
            return { id, ...(await farm.getLandState(id)).toObject(true) };
        }));
        return { displayName: await displayName(registry, wallet), count, records, hasMore: start + BigInt(length) < count };
    }
    if (tool.name === 'soils_panel') {
        const wallet = getAddress(args.wallet);
        const [id, plots, world, block, balance] = await Promise.all([
            farm.walletBinding(wallet), invoke({ name: 'soils_lands' }, { wallet, page: '0' }, ctx),
            farm.getEmissionState(), provider.getBlock('latest'), ctx.token.balanceOf(wallet)
        ]);
        const profile = id === ZeroHash ? null : (await farm.profiles(id)).toObject(true);
        const identityId = id === ZeroHash ? await farm.identityOf(wallet) : id;
        return { wallet, id: identityId, profile, plots, world: world.toObject(true), timestamp: block.timestamp, balance, chainId: ctx.chainId };
    }
    if (tool.name === 'soils_broker_inbox') {
        const end = args.endBlock === 'latest' ? await provider.getBlockNumber() : Number(amount(args, 'endBlock'));
        if (!Number.isSafeInteger(end)) throw new Error('区块号超出范围。');
        const start = Number(amount(args, 'startBlock'));
        if (!Number.isSafeInteger(start) || start > end || end - start >= 2000) throw new Error('每次查询范围须为 1–2,000 个区块。');
        const events = await farm.queryFilter(farm.filters.OrderCreated(null, null, args.id), start, end);
        if (events.length > 64 && start !== end) return { start, end, status: '请缩小事件范围', splitAt: Math.floor((start + end) / 2) };
        const orders = await Promise.all(events.slice(-64).map(async event => ({
            id: event.args.orderId, ...(await orderNames(registry, (await farm.getOrder(event.args.orderId)).toObject(true)))
        })));
        return { start, end, previousEndBlock: start > 0 ? start - 1 : null, orders };
    }
    const receipt = await provider.getTransactionReceipt(args.hash);
    if (!receipt) return { status: 'not_confirmed', hash: args.hash };
    const events = receipt.logs.filter(log => log.address.toLowerCase() === farm.target.toLowerCase())
        .map(log => farm.interface.parseLog(log)).filter(Boolean)
        .map(event => ({ name: event.name, args: event.args.toObject(true) }));
    return { status: receipt.status === 1 ? 'confirmed' : 'reverted', block: receipt.blockNumber, hash: receipt.hash, events };
}

const serialize = value => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item);
const reply = (id, result) => process.stdout.write(serialize({ jsonrpc: '2.0', id, result }) + '\n');
const protocolError = (id, code, message) =>
    process.stdout.write(serialize({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
const input = readline.createInterface({ input: process.stdin });
input.on('line', async line => {
    let request;
    try { request = JSON.parse(line); }
    catch { return protocolError(null, -32700, 'Parse error'); }
    if (request?.id === undefined) return;
    const { id, method, params } = request;
    if (method === 'initialize') {
        const supported = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
        return reply(id, { protocolVersion: supported.includes(params?.protocolVersion) ? params.protocolVersion : supported.at(-1),
            capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'soils-soil-age', version: '1.0.0' } });
    }
    if (method === 'ping') return reply(id, {});
    if (method === 'resources/list') return reply(id, { resources: [panelResource] });
    if (method === 'resources/read') {
        if (params?.uri !== panelUri) return protocolError(id, -32602, 'Resource not found');
        return reply(id, { contents: [{ ...panelResource, text: readFileSync(join(__dirname, 'panel.html'), 'utf8') }] });
    }
    if (method === 'tools/list') return reply(id, { tools: tools.map(({ method, mode, ...tool }) => tool) });
    if (method !== 'tools/call') return protocolError(id, -32601, 'Method not found');
    const tool = tools.find(item => item.name === params?.name);
    if (!tool) return protocolError(id, -32602, 'Tool not found');
    try {
        const result = await invoke(tool, params.arguments ?? {});
        return reply(id, { content: [{ type: 'text', text: serialize(result) }],
            ...(tool === panelTool ? { structuredContent: JSON.parse(serialize(result)) } : {}) });
    } catch (error) {
        return reply(id, { isError: true, content: [{ type: 'text', text: error.shortMessage ?? error.message }] });
    }
});
