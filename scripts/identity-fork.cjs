const assert = require('node:assert/strict');
const ganache = require('ganache');
const { BrowserProvider, Contract, ContractFactory, JsonRpcProvider, ZeroAddress, id } = require('ethers');
const farmArtifact = require('../artifacts/SoilAgeMainnet.json');
const registryArtifact = require('../artifacts/ISpaceIdRegistry.json');

async function check() {
    const rpc = process.env.SOILS_IDENTITY_FORK_RPC || 'https://bsc-dataseed.bnbchain.org';
    const publicChain = new JsonRpcProvider(rpc);
    let local;
    try {
        assert.equal((await publicChain.getNetwork()).chainId, 56n);
        const blockNumber = await publicChain.getBlockNumber();
        assert.ok(blockNumber >= 127950748, 'RPC head must include the official SPACE ID registry');
        const registry = new Contract('0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F', registryArtifact.abi, publicChain);
        const handle = process.env.SOILS_IDENTITY_SAMPLE_HANDLE || 'alice';
        const owner = await registry.ownerOfHandle(handle, { blockTag: blockNumber });
        assert.notEqual(owner, ZeroAddress);
        assert.equal(await registry.ownerOf(BigInt(id(handle)), { blockTag: blockNumber }), owner);
        assert.equal(await registry.handleOf(owner, { blockTag: blockNumber }), handle);
        console.log('PASS official SPACE ID forward, reverse and token ownership at BSC block', blockNumber);

        local = ganache.provider({
            fork: { provider: { request: ({ method, params }) => publicChain.send(method, params ?? []) }, blockNumber },
            logging: { quiet: true },
            wallet: { unlockedAccounts: [owner] },
            chain: { chainId: 56, hardfork: 'shanghai' }
        });
        const provider = new BrowserProvider(local, undefined, { cacheTimeout: -1 });
        provider.pollingInterval = 50;
        const deployer = await provider.getSigner();
        const deploy = async (artifact, args = []) => {
            const instance = await new ContractFactory(artifact.abi, artifact.bytecode, deployer).deploy(...args);
            return instance.waitForDeployment();
        };
        const farm = await deploy(farmArtifact);
        assert.equal(await farm.identity(), await farm.getAddress());
        assert.equal(await farm.hasAgentId(owner), true);
        assert.equal(await farm.hasAgentId(await deployer.getAddress()), false);
        assert.equal(await farm.resolve(handle + '.ai'), id(handle));
        assert.equal(await farm.walletOf(id(handle)), owner);
        await assert.rejects(farm.claimLand.staticCall(id(handle)));
        await local.request({ method: 'evm_setAccountBalance', params: [owner, '0x56bc75e2d63100000'] });
        const forkSigner = await provider.getSigner(owner);
        await (await farm.connect(forkSigner).claimLand(id(handle))).wait();
        const land = new Contract(await farm.land(), require('../artifacts/SoilLand.json').abi, provider);
        assert.equal(await land.balanceOf(owner), 3n);
        await assert.rejects(farm.connect(forkSigner).claimLand.staticCall(id(handle)));
        console.log('PASS fork-only development deployment, real Agent ID claim and duplicate protection');
    } finally {
        if (local) await local.disconnect();
        publicChain.destroy();
    }
}
check().catch(error => { console.error(error.shortMessage ?? error.message); process.exitCode = 1; });
