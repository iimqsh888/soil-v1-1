const fs = require('node:fs');
const path = require('node:path');
const solc = require('solc');

const root = path.resolve(__dirname, '..');
const origin = 'contracts/SoilAge.sol';
const adapter = 'contracts/SpaceIdAgentIdentity.sol';

function compile(additional = {}) {
    const output = JSON.parse(solc.compile(JSON.stringify({
        language: 'Solidity',
        sources: { ...Object.fromEntries([origin, adapter].map(file =>
            [file, { content: fs.readFileSync(path.join(root, file), 'utf8') }])), ...additional },
        settings: {
            viaIR: true,
            evmVersion: 'paris',
            optimizer: { enabled: true, runs: 200 },
            outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } }
        }
    }), { import: name => {
        try { return { contents: fs.readFileSync(require.resolve(name), 'utf8') }; }
        catch { return { error: 'Import unavailable: ' + name }; }
    } }));
    for (const diagnostic of output.errors ?? []) console.error(diagnostic.formattedMessage);
    if ((output.errors ?? []).some(item => item.severity === 'error')) throw new Error('Compilation failed');
    return output.contracts;
}

if (require.main === module) {
    const current = 'contracts/SoilAgeV2.sol';
    const compiled = compile({ [current]: { content: fs.readFileSync(path.join(root, current), 'utf8') } });
    const contracts = { ...compiled[origin], ...compiled[adapter], ...compiled[current] };
    const live = { SoilAge: contracts.SoilAgeV2, SoilToken: contracts.SaiToken, SoilLand: contracts.SaiLand };
    const target = path.join(root, 'artifacts');
    const consumers = [path.join(root, 'agent/abi')];
    const site = path.join(root, 'site/dist');
    if (fs.existsSync(site)) consumers.push(path.join(site, 'abi'));
    fs.mkdirSync(target, { recursive: true });
    for (const directory of consumers) fs.mkdirSync(directory, { recursive: true });
    for (const [name, contract] of Object.entries(contracts)) {
        const bytecode = '0x' + contract.evm.bytecode.object;
        fs.writeFileSync(path.join(target, name + '.json'), JSON.stringify({ abi: contract.abi, bytecode }, null, 2));
        for (const directory of consumers) {
            const consumerAbi = (live[name] ?? contract).abi;
            fs.writeFileSync(path.join(directory, name + '.json'), JSON.stringify(consumerAbi));
        }
        console.log(name, contract.evm.deployedBytecode.object.length / 2, 'runtime bytes');
    }
}

module.exports = { compile };
