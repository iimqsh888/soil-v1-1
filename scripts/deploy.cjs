const fs = require('node:fs');
const path = require('node:path');
const { Contract, ContractFactory, JsonRpcProvider, getAddress } = require('ethers');

async function deploy() {
    const [rpcUrl, adapterInput, signerAddress] = [
        process.env.SOILS_RPC_URL, process.env.SOILS_IDENTITY_ADAPTER, process.env.SOILS_DEPLOYER
    ];
    if (!rpcUrl || !adapterInput || !signerAddress) {
        throw new Error('Set SOILS_RPC_URL, SOILS_IDENTITY_ADAPTER and SOILS_DEPLOYER.');
    }
    const provider = new JsonRpcProvider(rpcUrl);
    if ((await provider.getNetwork()).chainId !== 97n) throw new Error('This script only supports BSC Testnet (97).');
    const identity = getAddress(adapterInput);
    if ((await provider.getCode(identity)) === '0x') throw new Error('No adapter code on testnet.');
    const { abi, bytecode } = require('../artifacts/SoilAge.json');
    const identityContract = new Contract(identity, require('../artifacts/IAgentIdentity.json').abi, provider);
    await identityContract.resolve('unregisteredsoilsprobe.ai');

    const directory = path.resolve(__dirname, '..', 'deployments');
    const target = path.join(directory, 'bsc-testnet.json');
    if (fs.existsSync(target)) throw new Error('A deployment is already recorded.');
    fs.mkdirSync(directory, { recursive: true });

    // The configured RPC must be backed by a trusted signer under the deployer's control.
    const signer = await provider.getSigner(getAddress(signerAddress));
    const farm = await new ContractFactory(abi, bytecode, signer).deploy(identity);
    const tx = farm.deploymentTransaction();
    await tx.wait(2);
    const config = { chainId: 97, soilAge: await farm.getAddress(), identity, land: await farm.land(),
        token: await farm.token(), transaction: tx.hash };
    fs.writeFileSync(target, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
    console.log(config);
}
deploy().catch(error => { console.error(error.shortMessage ?? error.message); process.exitCode = 1; });
