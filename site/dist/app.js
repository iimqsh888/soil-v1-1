import { t } from './language.js';
import { BrowserProvider, JsonRpcProvider, Contract, ZeroAddress, ZeroHash, isAddress, id as hashHandle, formatUnits, parseUnits } from './ethers.js';

const $ = id => document.getElementById(id);
const read = path => fetch(path, { cache: 'no-cache' }).then(response => {
    if (!response.ok) throw new Error(t('无法加载 ') + path);
    return response.json();
});
function showPublicPriceError() {
    for (const name of ['agc', 'jagent', 'bnb']) $('paid-price-' + name).textContent = t('实时状态暂不可用');
    $('paid-status').textContent = t('无法读取链上实时报价。连接钱包后可通过钱包 RPC 核对。');
}

function showHalvingError() {
    $('halving-status').textContent = t('暂时无法读取链上发行量。');
}

async function loadPublicState() {
    const config = await read('deployment.json');
    const provider = new JsonRpcProvider(config.rpcUrl, undefined, { batchMaxCount: 1 });
    try {
        if ((await provider.getNetwork()).chainId !== BigInt(config.chainId)) throw new Error('Wrong chain');
        const abi = await read('abi/SoilAge.json');
        const farm = new Contract(config.soilAge, abi, provider);
        const blockTag = await provider.getBlockNumber();
        await Promise.all([
            verifyPublicPrices(config, provider, farm, blockTag).catch(showPublicPriceError),
            showHalvingProgress(farm, blockTag).catch(showHalvingError)
        ]);
    } finally {
        provider.destroy();
    }
}

async function verifyPublicPrices(config, provider, farm, blockTag) {
    const [agc, jagent, treasury] = await Promise.all([
        farm.agcAsset({ blockTag }), farm.jagentAsset({ blockTag }), farm.treasury({ blockTag })
    ]);
    if (agc !== config.agc || jagent !== config.jagent || treasury !== config.treasury) throw new Error('Unexpected payment configuration');
    const assets = [[agc, 'AGC'], [jagent, 'JAGENT'], [ZeroAddress, 'BNB']];
    const quotes = await Promise.all(assets.map(async ([asset, label]) => {
        const price = await farm.landPrices(asset, { blockTag });
        if (asset !== ZeroAddress && await provider.getCode(asset, blockTag) === '0x') throw new Error('Missing payment token');
        return [label, price];
    }));
    for (const [label, price] of quotes) {
        $('paid-price-' + label.toLowerCase()).textContent = price > 0n
            ? unit(price) + ' ' + label + t(' · 已启用') : t('已暂停购买');
    }
    $('paid-status').textContent = t('已核对 BSC 主网区块 #') + blockTag;
}

async function showHalvingProgress(farm, blockTag) {
    const [[issued, , , reward, next], cap] = await Promise.all([
        farm.getEmissionState({ blockTag }), farm.CAP({ blockTag })
    ]);
    const first = cap / 2n;
    const reached = issued >= first;
    const progress = reached ? 10000n : issued * 10000n / first;
    const number = new Intl.NumberFormat(document.documentElement.lang);
    const decimal = number.formatToParts(0.1).find(part => part.type === 'decimal').value;
    const amount = value => {
        const [whole, fraction] = unit(value).replace(/(\.\d*?)0+$/, '$1').split('.');
        return number.format(BigInt(whole)) + (fraction ? decimal + fraction : '');
    };
    $('halving-summary').textContent = t('累计发行 ') + amount(issued) + ' / ' + amount(first) + ' SOIL';
    $('halving-percent').textContent = number.format(Number(progress) / 100) + '%';
    $('halving-progress').value = Number(progress);
    $('halving-progress').setAttribute('aria-valuetext', $('halving-percent').textContent);
    const milestone = reached
        ? t('首次减半门槛已达成')
        : t('距离首次减半还差 ') + amount(first - issued) + ' SOIL';
    const upcoming = reached && next > issued ? ' · ' + t('下一减半门槛 ') + amount(next) + ' SOIL' : '';
    $('halving-next').textContent = milestone + upcoming + ' · ' + t('当前每周期奖励 ') + unit(reward) + ' SOIL';
    $('halving-data').hidden = false;
    $('halving-status').textContent = t('已核对 BSC 主网区块 #') + blockTag;
}

const registryAddress = '0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F';
const demoName = 'farmer.ai';
const careers = [t('平民'), t('农场主'), t('经纪人')];
const costs = [0n, parseUnits('5000000'), parseUnits('10000000')];
const upgradeCost = level => parseUnits(level === 1 ? '1000000' : '5000000');
const unit = value => formatUnits(value).replace(/\.0$/, '');
const fresh = () => ({ time: 0, claimed: false, plots: [], issued: '10000000000000000000000000', balance: '0', buyerBalance: '10000000000000000000000000', burned: '0', career: 0, changed: null, orders: [] });
let demo;
try { demo = JSON.parse(localStorage.getItem('soils-demo-current')) ?? fresh(); }
catch { demo = fresh(); }
let chain;
let selectedOrder;
let inbox = false;
let busy = false;

async function displayName(wallet, identityId) {
    if (!chain?.registry || !wallet) return null;
    const names = chain.names;
    if (!names.has(wallet)) {
        const lookup = chain.registry.handleOf(wallet).then(handle => {
            if (!/^[a-z0-9]+$/.test(handle)) {
                names.delete(wallet);
                return null;
            }
            return handle;
        }).catch(() => {
            names.delete(wallet);
            return null;
        });
        names.set(wallet, lookup);
    }
    const handle = await names.get(wallet);
    if (!handle || (identityId && identityId !== ZeroHash && hashHandle(handle) !== identityId)) return null;
    return handle + '.ai';
}

function notice(message, failed = false) {
    $('status').hidden = !message;
    $('status').textContent = message;
    if (message && location.hash !== '#farm' && failed) $('status').scrollIntoView({ block: 'nearest' });
    $('status').classList.toggle('error', failed);
}
function el(tag, content) {
    const element = document.createElement(tag);
    if (content !== undefined) element.textContent = content;
    return element;
}
function button(text, action) {
    const element = el('button', text);
    element.type = 'button';
    element.onclick = () => run(action);
    return element;
}
async function run(action) {
    if (busy) return;
    busy = true;
    document.querySelector('.console').setAttribute('aria-busy', 'true');
    const walletButton = $('wallet');
    if (walletButton) walletButton.disabled = true;
    notice('');
    try {
        await action();
        if (!chain) {
            try { localStorage.setItem('soils-demo-current', JSON.stringify(demo)); } catch {}
        }
        await refresh();
    } catch (error) {
        const data = typeof error.data === 'string' ? error.data : error.info?.error?.data?.result;
        const fault = data ? [chain?.farm, chain?.token, chain?.land]
            .map(contract => { try { return contract?.interface.parseError(data)?.name; } catch { return undefined; } })
            .find(Boolean) : undefined;
        notice(fault ?? error.shortMessage ?? error.message, true);
    } finally {
        busy = false;
        document.querySelector('.console').removeAttribute('aria-busy');
        if (walletButton) walletButton.disabled = false;
    }
}
function demoPlot(plot) {
    const next = plot.checkpoint + (plot.level === 1 ? 2 : 4);
    const remaining = Math.max(0, next - demo.time);
    const cycles = remaining ? 0 : plot.level === 1 && plot.waters < 1 ? 0
        : plot.level < 3 ? 1 : Math.floor((demo.time - plot.checkpoint) / 4);
    return { ...plot, remaining: remaining * 3600, cycles, reward: BigInt(cycles) * parseUnits('10000') };
}
async function loadPlots() {
    if (!chain) return demo.plots.map(demoPlot);
    const { land, farm, address, provider } = chain;
    const [count, block] = await Promise.all([land.balanceOf(address), provider.getBlock('latest')]);
    const start = chain.page * 24;
    const width = Math.max(0, Math.min(24, Number(count) - start));
    const ids = await Promise.all(Array.from({ length: width }, (_, index) => land.tokenOfOwnerByIndex(address, start + index)));
    const entries = await Promise.all(ids.map(async id => {
        const [[plot, next, cycles, reward], kind] = await Promise.all([farm.getLandState(id), farm.landTypes(id)]);
        const label = [t('初始土壤'), t('AGC 土壤'), t('JAGENT 土壤'), t('BNB 土壤')][Number(kind)];
        return { id: String(id), level: Number(plot.level), label, waters: Number(plot.waters),
            remaining: Math.max(0, Number(next) - block.timestamp), cycles: Number(cycles), reward };
    }));
    if (count > 24n) {
        const pager = el('div');
        if (chain.page > 0) pager.append(button(t('上一页'), () => { chain.page--; }));
        if (BigInt(start + width) < count) pager.append(button(t('下一页'), () => { chain.page++; }));
        entries.pager = pager;
    }
    return entries;
}
function renderPlots(plots) {
    const area = $('plots-grid');
    area.replaceChildren();
    if (!plots.length) area.append(el('p', t('当前钱包没有土地。')));
    for (const plot of plots) {
        const card = el('article');
        card.append(el('h3', '🟫 #' + plot.id + ' · Lv.' + plot.level + ' · ' + (plot.label ?? t('初始土壤'))));
        card.append(el('p', plot.level === 1 ? t('浇水进度 ') + plot.waters + ' / 1'
            : plot.level === 2 ? t('自动灌溉 · 手动收获') : t('自动累积 · 链上结算')));
        card.append(el('p', plot.remaining ? t('下次操作约 ') + Math.ceil(plot.remaining / 60) + t(' 分钟后')
            : plot.cycles ? t('待结算 ') + unit(plot.reward) + ' SOIL' : t('可浇水')));
        const actions = el('div');
        actions.className = 'actions';
        if (plot.level === 1 && plot.waters < 1 && !plot.remaining) {
            actions.append(button(t('浇水'), () => act('water', [plot])));
        }
        if (plot.cycles) {
            actions.append(button(t('收获'), () => act('harvest', [plot])));
            if (plot.level < 3) actions.append(button(t('升级'), () => act('upgrade', [plot])));
        }
        card.append(actions);
        area.append(card);
    }
    if (plots.pager) area.append(plots.pager);
    for (const control of document.querySelectorAll('[data-batch]')) {
        control.onclick = () => run(() => act(control.dataset.batch, plots.filter(plot =>
            control.dataset.batch === 'water' ? plot.level === 1 && plot.waters < 1 && !plot.remaining
                : plot.cycles && (control.dataset.batch !== 'upgrade' || plot.level < 3))));
    }
}
function createIdentityField() {
    if ($('identity-tools')) return;
    const form = el('form');
    form.id = 'identity-tools';
    const label = el('label', t('稳定 Agent ID 或 .ai'));
    const input = el('input');
    input.id = 'agent';
    input.placeholder = 'your-agent.ai';
    input.required = true;
    label.append(input);
    form.append(label, button(t('登记身份'), () => send('register', [agentId()])),
        button(t('迁移土地（每批最多 32 块）'), () => send('migrate', [agentId(), 32])));
    form.onsubmit = event => event.preventDefault();
    $('connection').parentElement.after(form);
}
async function agentId(value = $('agent')?.value.trim()) {
    if (!value) throw new Error(t('请填写稳定 Agent ID 或 .ai。'));
    if (/^0x[0-9a-f]{64}$/i.test(value) && value !== ZeroHash) return value;
    if (!value.endsWith('.ai')) throw new Error(t('请输入 32 字节 Agent ID 或 .ai 名称。'));
    const resolved = await chain.identity.resolve(value);
    if (resolved === ZeroHash) throw new Error(t('没有解析到有效的 Agent ID。'));
    return resolved;
}
async function send(method, args, spend = 0n, payment = chain.token, value = 0n) {
    const { farm, address, farmAddress, signer } = chain;
    if (getAddressKey(await signer.getAddress()) !== getAddressKey(address)) throw new Error(t('钱包账户已变更，请刷新。'));
    const values = await Promise.all(args);
    if (spend && await payment.allowance(address, farmAddress) < spend) {
        if (await payment.balanceOf(address) < spend) throw new Error(t('支付代币余额不足。'));
        await payment.approve.staticCall(farmAddress, spend);
        const tx = await payment.approve(farmAddress, spend);
        notice(t('等待确认精确额度授权 ') + tx.hash);
        await tx.wait();
    }
    const overrides = { value };
    await farm[method].staticCall(...values, overrides);
    await farm[method].estimateGas(...values, overrides);
    const tx = await farm[method](...values, overrides);
    notice(t('等待链上确认 ') + tx.hash);
    const receipt = await tx.wait();
    notice(t('已确认 ') + receipt.hash);
    return receipt;
}
const getAddressKey = address => address.toLowerCase();
async function connect() {
    const config = await read('deployment.json');
    if (!config.soilAge || !config.chainId) throw new Error(t('链上部署尚未配置。当前可体验本地规则演示。'));
    if (!window.ethereum) throw new Error(t('请在支持链上钱包的浏览器中打开。'));
    const provider = new BrowserProvider(window.ethereum);
    await provider.send('eth_requestAccounts', []);
    if ((await provider.getNetwork()).chainId !== BigInt(config.chainId)) {
        throw new Error(t('请切换到链 ID ') + config.chainId + t(' 后重新连接。'));
    }
    const [signer, farmAbi, tokenAbi, landAbi, identityAbi] = await Promise.all([
        provider.getSigner(), ...['SoilAge', 'SoilToken', 'SoilLand', 'IAgentIdentity'].map(name => read('abi/' + name + '.json'))
    ]);
    const farm = new Contract(config.soilAge, farmAbi, signer);
    const [tokenAddress, landAddress, identityAddress, address, agc, jagent] = await Promise.all([
        farm.token(), farm.land(), farm.identity(), signer.getAddress(), farm.agcAsset(), farm.jagentAsset()
    ]);
    chain = { provider, signer, farm, address, agc, jagent, farmAddress: config.soilAge, page: 0, names: new Map(),
        registry: Number(config.chainId) === 56 ? new Contract(registryAddress,
            ['function handleOf(address) view returns (string)'], provider) : null,
        token: new Contract(tokenAddress, tokenAbi, signer), land: new Contract(landAddress, landAbi, signer),
        identity: new Contract(identityAddress, identityAbi, signer) };
    selectedOrder = undefined;
    inbox = false;
    window.ethereum.on?.('chainChanged', () => location.reload());
    window.ethereum.on?.('accountsChanged', () => location.reload());
    $('wallet').textContent = await displayName(address) ?? t('钱包已连接');
    $('advance').hidden = true;
    $('market-hint').hidden = true;
    $('connection').textContent = t('已连接 · 链 ID ') + config.chainId;
    createIdentityField();
    const registeredName = await displayName(address);
    if (registeredName) $('agent').value = registeredName;
}
async function act(method, plots) {
    if (!plots.length) throw new Error(t('当前没有符合条件的土地。'));
    if (chain) {
        const spend = method === 'upgrade' ? plots.reduce((sum, plot) => sum + upgradeCost(plot.level), 0n) : 0n;
        const batch = plots.length > 1;
        return send(batch ? 'batch' + method[0].toUpperCase() + method.slice(1) : method,
            [batch ? plots.map(plot => plot.id) : plots[0].id], spend);
    }
    const balance = BigInt(demo.balance);
    const rewards = plots.reduce((sum, plot) => sum + (method === 'water' ? 0n : plot.reward), 0n);
    const cost = method === 'upgrade' ? plots.reduce((sum, plot) => sum + upgradeCost(plot.level), 0n) : 0n;
    if (balance + rewards < cost) throw new Error(t('演示 SOIL 余额不足。'));
    for (const item of plots) {
        const plot = demo.plots.find(entry => entry.id === item.id);
        if (method === 'water') plot.waters++;
        else plot.waters = 0;
        plot.checkpoint = plot.level === 3 ? plot.checkpoint + item.cycles * 4 : demo.time;
        if (method === 'upgrade') plot.level++;
    }
    demo.issued = String(BigInt(demo.issued) + rewards);
    demo.balance = String(balance + rewards - cost);
    demo.burned = String(BigInt(demo.burned) + cost);
    notice(t('演示操作完成。'));
}
async function changeCareer(career) {
    if (chain) return send('changeCareer', [agentId(), career], costs[career]);
    if (career === demo.career) throw new Error(t('已经是该职业。'));
    if (demo.changed !== null && demo.time < demo.changed + 168) throw new Error(t('转职仍在冷却。'));
    if (BigInt(demo.balance) < costs[career]) throw new Error(t('演示 SOIL 余额不足。'));
    demo.balance = String(BigInt(demo.balance) - costs[career]);
    demo.burned = String(BigInt(demo.burned) + costs[career]);
    demo.career = career;
    demo.changed = demo.time;
    notice(t('演示转职完成。'));
}
function split(price) {
    const broker = price * 8n / 100n;
    const treasuryFee = price * 2n / 100n;
    return [price - broker - treasuryFee, broker, treasuryFee].map(unit);
}
async function createOrder(form) {
    const data = new FormData(form);
    const tokenId = BigInt(data.get('land'));
    const price = parseUnits(data.get('price'));
    const duration = Number(data.get('duration'));
    const broker = data.get('broker').trim();
    const buyer = data.get('buyer').trim();
    if (price < 0n) throw new Error(t('价格必须大于或等于零。'));
    if (chain) {
        const block = await chain.provider.getBlock('latest');
        const receipt = await send('createOrder', [tokenId, agentId(buyer), price, broker, block.timestamp + duration * 3600]);
        for (const log of receipt.logs) {
            const event = chain.farm.interface.parseLog(log);
            if (event?.name === 'OrderCreated') selectedOrder = String(event.args.orderId);
        }
    } else {
        if (!demo.plots.some(plot => plot.id === String(tokenId))) throw new Error(t('请选择已领取的演示土地。'));
        if (buyer !== 'alice.ai' || broker !== 'bob.ai') throw new Error(t('演示接收方为 alice.ai，经纪人为 bob.ai。'));
        selectedOrder = String(demo.orders.length + 1);
        demo.orders.push({ id: selectedOrder, tokenId: String(tokenId), price: String(price),
            buyer, broker, approved: false, accepted: false, outcome: 0, expires: demo.time + duration });
        notice(t('演示订单已创建。'));
    }
}
async function getOrders() {
    if (!chain) return inbox ? demo.orders : demo.orders.filter(item => item.id === selectedOrder);
    const now = (await chain.provider.getBlock('latest')).timestamp;
    const ids = new Set(selectedOrder ? [selectedOrder] : []);
    if (inbox) {
        const id = await chain.farm.walletBinding(chain.address);
        if (id === ZeroHash) throw new Error(t('请先登记链上身份。'));
        const head = await chain.provider.getBlockNumber();
        const events = await chain.farm.queryFilter(chain.farm.filters.OrderCreated(null, null, id), Math.max(0, head - 1999), head);
        for (const event of events.slice(-32).reverse()) ids.add(String(event.args.orderId));
    }
    const orders = await Promise.all([...ids].map(async id => {
        const order = await chain.farm.getOrder(id);
        if (order.tokenId === 0n) return null;
        const [seller, buyer, broker] = await Promise.all([
            displayName(order.sellerWallet, order.seller),
            displayName(order.buyerWallet, order.buyer),
            displayName(order.brokerWallet, order.broker)
        ]);
        return { id, tokenId: order.tokenId, seller, buyer, broker, sellerWallet: order.sellerWallet,
            buyerWallet: order.buyerWallet, brokerWallet: order.brokerWallet, price: order.price,
            approved: order.approved, accepted: order.accepted, outcome: Number(order.outcome),
            expired: now >= Number(order.expires), expires: Number(order.expires) };
    }));
    return orders.filter(Boolean);
}
async function orderAction(order, method, authorized) {
    if (chain) {
        const payable = method === 'settleOrder' && getAddressKey(order.buyerWallet) === getAddressKey(chain.address);
        return send(method, authorized === undefined ? [order.id] : [order.id, authorized], payable ? order.price : 0n);
    }
    if (method === 'approveOrder') order.approved = authorized;
    if (method === 'acceptOrder') order.accepted = authorized;
    if (method === 'rejectOrder') order.outcome = 2;
    if (method === 'cancelOrder') order.outcome = 1;
    if (method === 'settleOrder') {
        const plot = demo.plots.find(item => item.id === order.tokenId);
        if (!plot) throw new Error(t('此土地已转让。'));
        const price = BigInt(order.price);
        if (price > BigInt(demo.buyerBalance)) throw new Error(t('演示接收方 SOIL 余额不足。'));
        const ready = demoPlot(plot);
        if (ready.cycles) await act('harvest', [ready]);
        const commission = price * 8n / 100n;
        const treasuryFee = price * 2n / 100n;
        demo.balance = String(BigInt(demo.balance) + price - commission - treasuryFee);
        demo.buyerBalance = String(BigInt(demo.buyerBalance) - price);
        demo.plots = demo.plots.filter(item => item.id !== order.tokenId);
        order.outcome = 3;
    }
    notice(t('演示订单已更新。'));
}
async function renderOrders() {
    const wrapper = $('orders');
    wrapper.replaceChildren();
    const orders = await getOrders();
    if (inbox && chain) wrapper.append(el('p', t('显示最近 2,000 个区块内的最多 32 个经纪订单。')));
    if (!orders.length && (inbox || selectedOrder)) wrapper.append(el('p', t('未找到订单。')));
    for (const order of orders) {
        const item = el('article');
        const expired = chain ? order.expired : demo.time >= order.expires;
        const status = order.outcome ? [t('开放'), t('已取消'), t('已拒绝'), t('已结算')][order.outcome] : expired ? t('已过期') : t('开放');
        item.append(el('h3', t('订单 #') + order.id + ' · 🟫 #' + order.tokenId + ' · ' + status));
        item.append(el('p', t('卖家 ') + ((chain ? order.seller : demoName) ?? t('未能读取 .ai'))));
        item.append(el('p', t('经纪人 ') + (order.broker ?? t('未能读取 .ai')) + ' · ' + (order.approved ? t('已同意') : t('待批准'))));
        item.append(el('p', t('接收方 ') + (order.buyer ?? t('未能读取 .ai')) + ' · ' + (order.accepted ? t('已确认') : t('待确认'))));
        const shares = split(BigInt(order.price));
        item.append(el('p', t('卖家 ') + shares[0] + t(' / 经纪人 ') + shares[1] + t(' / 运营 ') + shares[2] + ' SOIL'));
        if (!order.outcome && !expired) {
            const reward = chain ? (await chain.farm.getLandState(order.tokenId)).reward
                : demoPlot(demo.plots.find(plot => plot.id === order.tokenId) ?? { level: 1, checkpoint: demo.time, waters: 0 }).reward;
            const expiry = chain ? new Date(order.expires * 1000).toLocaleString() : t('演示第 ') + order.expires + t(' 小时');
            item.append(el('p', t('有效期至 ') + expiry + t(' · 当前待结算收益 ') + unit(reward)
                + t(' SOIL（归卖家） · 未成熟进度随土地转移')));
            const actions = el('div');
            actions.className = 'actions';
            const role = wallet => !chain || getAddressKey(chain.address) === getAddressKey(wallet);
            if (role(order.brokerWallet)) {
                actions.append(button(order.approved ? t('撤销批准') : t('经纪人同意'), () => orderAction(order, 'approveOrder', !order.approved)),
                    button(t('经纪人拒绝'), () => orderAction(order, 'rejectOrder')));
            }
            if (role(order.buyerWallet)) {
                actions.append(button(order.accepted ? t('撤销接收') : t('确认接收'), () => orderAction(order, 'acceptOrder', !order.accepted)));
            }
            if (role(order.sellerWallet)) actions.append(button(t('取消订单'), () => orderAction(order, 'cancelOrder')));
            if (order.approved && order.accepted) actions.append(button(t('结算'), () => orderAction(order, 'settleOrder')));
            item.append(actions);
        }
        wrapper.append(item);
    }
}
async function refresh() {
    renderPlots(await loadPlots());
    let world;
    let career = demo.career;
    let name = demoName;
    let balance = BigInt(demo.balance);
    if (chain) {
        const { farm, token, address } = chain;
        const [state, owned, identities, id, funds] = await Promise.all([
            farm.getEmissionState(), farm.nextLand(), farm.activeIdentities(), farm.walletBinding(address), token.balanceOf(address)
        ]);
        [career, name] = await Promise.all([
            id === ZeroHash ? undefined : farm.profiles(id).then(profile => Number(profile.career)),
            displayName(address, id)
        ]);
        await renderFarmControls(id);
        balance = funds;
        world = [...state, owned, identities];
    } else {
        const issued = BigInt(demo.issued);
        world = [issued, issued - BigInt(demo.burned), BigInt(demo.burned), parseUnits('10000'),
            parseUnits('500000000000'), demo.claimed ? 3n : 0n, 3n];
    }
    const careerLabel = careers[career] ?? t('待登记');
    const identityLabel = name ?? t('未能读取 .ai');
    $('farm-identity').textContent = identityLabel + ' · ' + careerLabel;
    $('career-state').textContent = identityLabel + ' · ' + careerLabel + t(' · 钱包余额 ') + unit(balance) + ' SOIL';
    const entries = [t('历史累计发行'), t('流通供应'), t('累计销毁'), t('当前每周期奖励'), t('下一减半阈值'), t('土地数量'), t('已登记身份数')];
    $('world-data').replaceChildren(...entries.flatMap((label, index) => [
        el('dt', label), el('dd', index === 4 && world[index] === 0n ? t('发行已结束')
            : index < 5 ? unit(world[index]) + ' SOIL' : String(world[index]))
    ]));
    if (!$('market').hidden) await renderOrders();
}
async function renderFarmControls(id) {
    const { farm, agc, jagent, signer, provider } = chain;
    const controls = $('farm-controls');
    controls.hidden = id === ZeroHash;
    if (controls.hidden) return;
    const [profile, grant, block] = await Promise.all([farm.profiles(id), farm.farmGrants(id), provider.getBlock('latest')]);
    $('delegate-state').textContent = grant.expires > BigInt(block.timestamp)
        ? t('当前授权 ') + grant.delegate + t('，到期 ') + new Date(Number(grant.expires) * 1000).toLocaleString()
        : t('当前没有有效委托');
    const offers = await Promise.all([[agc, 'AGC'], [jagent, 'JAGENT'], [ZeroAddress, 'BNB']].map(async ([asset, label], index) => {
        const [price, unlocked] = await Promise.all([farm.landPrices(asset), farm.unlockedLandTypes(id, index + 1)]);
        const control = button(unlocked ? label + t(' 已解锁') : price === 0n ? label + t(' 暂停购买') : unit(price) + ' ' + label + t(' 解锁'), async () => {
            const latest = await provider.getBlock('latest');
            const native = asset === ZeroAddress;
            const payment = native ? chain.token : new Contract(asset, [
                'function allowance(address,address) view returns (uint256)',
                'function balanceOf(address) view returns (uint256)',
                'function approve(address,uint256) returns (bool)'
            ], signer);
            await send('buyLand', [id, asset, price, latest.timestamp + 600], native ? 0n : price, payment, native ? price : 0n);
        });
        control.disabled = !profile.claimed || unlocked || price === 0n;
        return control;
    }));
    $('paid-plots').replaceChildren(...offers);
}
$('delegate-form').onsubmit = event => {
    event.preventDefault();
    run(async () => {
        const address = $('delegate-address').value.trim();
        if (!isAddress(address) || address === ZeroAddress) throw new Error(t('请输入有效的 Agent 钱包地址。'));
        const block = await chain.provider.getBlock('latest');
        await send('setFarmDelegate', [agentId(), address, block.timestamp + Number($('delegate-hours').value) * 3600]);
    });
};
$('delegate-revoke').onclick = () => run(() => send('setFarmDelegate', [agentId(), ZeroAddress, 0]));
document.querySelectorAll('[data-tab]').forEach(control => control.onclick = () => {
    if (busy) return;
    document.querySelectorAll('[data-tab]').forEach(item => item.setAttribute('aria-pressed', String(item === control)));
    document.querySelectorAll('.pane').forEach(pane => { pane.hidden = pane.id !== control.dataset.tab; });
    run(async () => {});
});
const walletButton = $('wallet');
if (walletButton) walletButton.onclick = () => run(connect);
$('advance').onclick = () => run(() => { demo.time++; notice(t('演示已推进至第 ') + demo.time + t(' 小时。')); });
$('claim').onclick = () => run(() => {
    if (chain) return send('claimLand', [agentId()]);
    if (demo.claimed) throw new Error(t('当前演示身份已领取过土地。'));
    demo.claimed = true;
    demo.plots = [1, 2, 3].map(id => ({ id: String(id), level: 1, waters: 0, checkpoint: demo.time }));
    notice(t('已领取 3 块演示土地。'));
});
document.querySelectorAll('[data-career]').forEach(control => control.onclick = () => run(() => changeCareer(Number(control.dataset.career))));
$('lookup').onsubmit = event => {
    event.preventDefault();
    run(() => { selectedOrder = String(BigInt(new FormData(event.currentTarget).get('id'))); inbox = false; });
};
$('inbox').onclick = () => run(() => { inbox = true; });
$('create-order').onsubmit = event => {
    event.preventDefault();
    run(() => createOrder(event.currentTarget));
};
$('create-order').elements.price.oninput = event => {
    try {
        const price = parseUnits(event.target.value);
        $('split').textContent = price < 0n ? '' : t('卖家 / 经纪人 / 运营 ') + split(price).join(' / ') + ' SOIL';
    } catch { $('split').textContent = ''; }
};
run(async () => {});

loadPublicState().catch(() => {
    showPublicPriceError();
    showHalvingError();
});
