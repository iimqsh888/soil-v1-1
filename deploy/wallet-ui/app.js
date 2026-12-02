import { Interface, formatEther, getAddress, keccak256 } from './ethers.js';
import { release } from './single-release.js';

const registry = '0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F';
const explorer = 'https://bscscan.com';
const iface = new Interface(release.abi);
const $ = id => document.getElementById(id);
let wallet, hash, ethereum;
let ready = false;
let busy = false;

const rpc = (method, params = []) => ethereum.request({ method, params });
const key = wallet => 'soils-v101-direct:' + wallet.toLowerCase();
const isHash = value => /^0x[0-9a-f]{64}$/i.test(value ?? '');
const same = (left, right) => !!left && !!right && getAddress(left) === getAddress(right);
const show = message => { $('status').textContent = message; };

function draw(target, rows) {
    $(target).replaceChildren(...rows.flatMap(([name, value, label]) => {
        const term = document.createElement('dt');
        term.textContent = name;
        const content = document.createElement('dd');
        if (label) content.append(link(label, value));
        else content.textContent = value;
        return [term, content];
    }));
}
function link(type, value) {
    const a = document.createElement('a');
    a.href = explorer + '/' + type + '/' + value;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = value;
    return a;
}
function remember(transaction, account = wallet) {
    try { localStorage.setItem(key(account), transaction); } catch {}
}
async function context() {
    const [network, accounts] = await Promise.all([rpc('eth_chainId'), rpc('eth_accounts')]);
    if (BigInt(network) !== 56n || !same(accounts[0], wallet)) throw new Error('钱包账户或网络已改变，请重新连接。');
}
const transaction = () => ({ from: wallet, data: release.bytecode, value: '0x0' });

async function receiptFor(id, allowUnknown) {
    const [tx, receipt] = await Promise.all([
        rpc('eth_getTransactionByHash', [id]), rpc('eth_getTransactionReceipt', [id])
    ]);
    if (!tx && !receipt && allowUnknown) return null;
    if (!tx || tx.to !== null || !same(tx.from, wallet) || BigInt(tx.value) !== 0n
        || tx.input?.toLowerCase() !== release.bytecode.toLowerCase()) {
        throw new Error('交易与当前钱包或单笔部署字节码不匹配。');
    }
    return receipt;
}
async function verifyDeployment(receipt) {
    const soilAge = getAddress(receipt.contractAddress);
    const call = async name => iface.decodeFunctionResult(name,
        await rpc('eth_call', [{ to: soilAge, data: iface.encodeFunctionData(name) }, 'latest']))[0];
    const [identity, boundRegistry, land, token, cap] = await Promise.all(
        ['identity', 'REGISTRY', 'land', 'token', 'CAP'].map(call)
    );
    if (!same(identity, soilAge) || !same(boundRegistry, registry) || cap !== 1_000_000_000_000n * 10n ** 18n) {
        throw new Error('已广播交易，部署地址校验失败，请查看链上回执。');
    }
    for (const address of [land, token]) {
        if (await rpc('eth_getCode', [address, 'latest']) === '0x') throw new Error('子合约代码缺失。');
    }
    const result = { chainId: 56, soilAge, identity, registry, land, token, transaction: hash };
    draw('addresses', [['核心合约', soilAge], ['官方 SPACE ID 注册表', registry], ['土地 NFT', land], ['SOIL', token]]
        .map(([label, value]) => [label, value, 'address']));
    $('download').onclick = () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'soils-bsc-mainnet.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    $('result').hidden = false;
    $('farm-detail').textContent = '链上回执成功 · ' + soilAge;
    show('主网交易已确认，合约地址已校验。');
}
async function refresh() {
    ready = false;
    await context();
    $('result').hidden = true;
    $('farm-tx').replaceChildren(...(hash ? [link('tx', hash)] : []));
    if (hash) {
        const receipt = await receiptFor(hash, true);
        if (!receipt) {
            $('farm-detail').textContent = '已记录交易哈希，等待链上确认';
            show('上链后点击刷新回执。');
            return;
        }
        if (BigInt(receipt.status) !== 0n) return verifyDeployment(receipt);
    }
    if (keccak256(release.bytecode) !== release.hash) throw new Error('部署字节码校验失败。');
    if (await rpc('eth_getCode', [registry, 'latest']) === '0x') throw new Error('官方 SPACE ID 注册表在当前 RPC 上不可用。');
    const [gas, price] = await Promise.all([rpc('eth_estimateGas', [transaction()]), rpc('eth_gasPrice')]);
    $('farm-detail').textContent = '预计 Gas ' + BigInt(gas).toLocaleString('en-US')
        + ' · 约 ' + formatEther(BigInt(gas) * BigInt(price)) + ' BNB，最终以钱包为准';
    ready = true;
    show(hash ? '上一笔交易回滚，可重新部署。' : '可以签名部署土壤纪元。');
}
async function connect(request) {
    ready = false;
    ethereum = window.ethereum;
    if (!ethereum?.request) throw new Error('请在支持 BSC 的钱包内置浏览器或装有钱包扩展的浏览器打开。');
    const accounts = await rpc(request ? 'eth_requestAccounts' : 'eth_accounts');
    if (!accounts.length) throw new Error('钱包未连接。');
    wallet = getAddress(accounts[0]);
    $('account').textContent = wallet;
    const correct = BigInt(await rpc('eth_chainId')) === 56n;
    $('switch').hidden = correct;
    $('resume').hidden = !correct;
    try { hash = localStorage.getItem(key(wallet)); } catch { hash = undefined; }
    if (!isHash(hash)) hash = undefined;
    if (correct) await refresh();
    else show('请切换到 BNB Smart Chain 主网（56）。');
}
function renderButtons() {
    for (const id of ['connect', 'switch', 'refresh']) $(id).disabled = busy;
    $('farm').disabled = busy || !ready;
}
async function run(action) {
    if (busy) return;
    busy = true;
    renderButtons();
    try { await action(); }
    catch (error) {
        ready = false;
        show(error.code === 4001 ? '钱包取消操作，刷新后可以重试。' : (error.shortMessage || error.message || '钱包请求失败。'));
    } finally {
        busy = false;
        renderButtons();
    }
}
$('connect').onclick = () => run(() => connect(true));
$('switch').onclick = () => run(async () => {
    await rpc('wallet_switchEthereumChain', [{ chainId: '0x38' }]);
    await connect(false);
});
$('refresh').onclick = () => run(refresh);
$('farm').onclick = () => run(async () => {
    await refresh();
    if (!ready) return;
    const tx = transaction();
    const estimate = BigInt(await rpc('eth_estimateGas', [tx]));
    tx.gas = '0x' + ((estimate * 120n + 99n) / 100n).toString(16);
    await context();
    const account = wallet;
    const sent = await rpc('eth_sendTransaction', [tx]);
    if (!isHash(sent)) throw new Error('钱包未返回可验证的交易哈希。');
    remember(sent, account);
    if (!same(wallet, account)) throw new Error('请连接原钱包后恢复交易 ' + sent);
    hash = sent;
    ready = false;
    $('farm-tx').replaceChildren(link('tx', hash));
    $('farm-detail').textContent = '等待链上确认';
    show('钱包已广播交易，请在上链后刷新回执。');
});
$('recover').onsubmit = event => {
    event.preventDefault();
    run(async () => {
        await context();
        const candidate = $('hash').value.trim();
        if (!isHash(candidate)) throw new Error('请填写有效的交易哈希。');
        await receiptFor(candidate, false);
        hash = candidate;
        remember(hash);
        await refresh();
    });
};
function reset() {
    wallet = hash = undefined;
    ready = false;
    $('account').textContent = '';
    $('result').hidden = true;
    $('resume').hidden = true;
    $('switch').hidden = true;
    $('farm-tx').replaceChildren();
    show('账户或网络已改变，请重新连接。');
    renderButtons();
}
window.ethereum?.on?.('accountsChanged', reset);
window.ethereum?.on?.('chainChanged', reset);
draw('fingerprints', [['土壤纪元创建字节码 Keccak-256', release.hash]]);
