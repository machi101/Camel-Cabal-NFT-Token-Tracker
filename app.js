const CONTRACT_ADDRESS = "0x000Caba1002917B27300d7b67Be2d1C51B93bF00";
const MIRROR_ADDRESS = "0x9f2F3E04c67AD0854A6b225d5FDdBaE513dF0fCC";
const RPC_URL = "wss://ethereum-rpc.publicnode.com"; // Public WebSocket RPC
const EXPLORER_URL = "https://etherscan.io";

// Standard ABI for ERC721 and DN404 Base
const ABI = [
    "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
    "function totalSupply() view returns (uint256)",
    "function balanceOf(address account) view returns (uint256)",
    "function mirrorERC721() view returns (address)"
];

let provider;
let contract;
let mirrorContract;
let totalMints = 0;
let totalBurns = 0;
let scarcityChart = null;   // Pie chart instance
let activityChart = null;   // Bar chart instance
const MAX_THEORETICAL_NFTS = 2222; // 2.222B total supply / 1M per NFT
const DEPLOY_BLOCK = 24986373; // Block the Mirror contract was deployed at

// Scarcity Score State
let lastMintCount = 0;
let lastOsFloor = 0;
let lastImpliedFloor = 0;

const statusDot = document.getElementById('connection-status');
const statusText = document.getElementById('status-text');
const totalMintsEl = document.getElementById('total-mints');
const totalBurnsEl = document.getElementById('total-burns');
const latestBlockEl = document.getElementById('latest-block');
const mintsBody = document.getElementById('mints-body');
const emptyState = document.getElementById('empty-state');
const currentSupplyEl = document.getElementById('current-supply');
const unmintableNftsEl = document.getElementById('unmintable-nfts');

// Tab elements
const tabMints = document.getElementById('tab-mints');
const tabStats = document.getElementById('tab-stats');
const viewMints = document.getElementById('view-mints');
const viewStats = document.getElementById('view-stats');

function setupTabs() {
    tabMints.addEventListener('click', (e) => {
        e.preventDefault();
        tabMints.classList.add('active-tab');
        tabStats.classList.remove('active-tab');
        viewMints.style.display = 'block';
        viewStats.style.display = 'none';
    });

    tabStats.addEventListener('click', (e) => {
        e.preventDefault();
        tabStats.classList.add('active-tab');
        tabMints.classList.remove('active-tab');
        viewStats.style.display = 'block';
        viewMints.style.display = 'none';
    });
}

function updateChart(current, mintable, unmintable) {
    Chart.register(ChartDataLabels);
    if (!scarcityChart) {
        const ctx = document.getElementById('scarcityChart').getContext('2d');
        scarcityChart = new Chart(ctx, {
            type: 'pie',
            data: {
                labels: ['Minted NFTs', 'Mintable (LP & CEX)', 'Fractional Dust'],
                datasets: [{
                    data: [current, mintable, unmintable],
                    backgroundColor: ['#007a33', '#f0ad4e', '#d9534f'],
                    borderColor: ['#fff', '#fff', '#fff'],
                    borderWidth: 1
                }]
            },
            options: {
                responsive: true,
                plugins: {
                    legend: { position: 'bottom' },
                    title: { display: true, text: 'Total Theoretical NFT Supply Distribution' },
                    datalabels: {
                        formatter: (value, context) => {
                            if (value < 1) return null;
                            const sum = context.chart.data.datasets[0].data.reduce((a, b) => a + b, 0);
                            const percentage = (value * 100 / sum).toFixed(1) + "%";
                            const nftCount = Math.floor(value).toLocaleString() + " NFTs";
                            return percentage + "\n" + nftCount;
                        },
                        color: '#fff',
                        font: { weight: 'bold', size: 13 },
                        textShadowBlur: 4,
                        textShadowColor: '#000',
                        textAlign: 'center'
                    }
                }
            }
        });
    } else {
        scarcityChart.data.datasets[0].data = [current, mintable, unmintable];
        scarcityChart.update();
    }
}

function renderActivityChart(events) {
    const DEPLOY_TIMESTAMP = 1746316800;
    const mintsByDay = {};
    const burnsByDay = {};

    for (const event of events) {
        const secondsSinceDeploy = (event.blockNumber - DEPLOY_BLOCK) * 12;
        const date = new Date((DEPLOY_TIMESTAMP + secondsSinceDeploy) * 1000);
        const dayKey = date.toISOString().slice(0, 10);
        if (event.eventType === 'Mint') mintsByDay[dayKey] = (mintsByDay[dayKey] || 0) + 1;
        else burnsByDay[dayKey] = (burnsByDay[dayKey] || 0) + 1;
    }

    const allDays = [...new Set([...Object.keys(mintsByDay), ...Object.keys(burnsByDay)])].sort();
    const mintData = allDays.map(d => mintsByDay[d] || 0);
    const burnData = allDays.map(d => burnsByDay[d] || 0);
    const labels = allDays.map(d => {
        const [y, m, day] = d.split('-');
        return new Date(y, m - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    });

    const ctx = document.getElementById('activityChart').getContext('2d');
    if (activityChart) {
        activityChart.data.labels = labels;
        activityChart.data.datasets[0].data = mintData;
        activityChart.data.datasets[1].data = burnData;
        activityChart.update();
        return;
    }
    activityChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [
                { label: 'Mints', data: mintData, backgroundColor: 'rgba(0, 122, 51, 0.8)', borderColor: '#007a33', borderWidth: 1 },
                { label: 'Burns', data: burnData, backgroundColor: 'rgba(217, 83, 79, 0.75)', borderColor: '#d9534f', borderWidth: 1 }
            ]
        },
        options: {
            responsive: true,
            plugins: { legend: { position: 'top' }, datalabels: { display: false } },
            scales: {
                x: { ticks: { maxRotation: 45, minRotation: 30, font: { size: 11 } }, grid: { display: false } },
                y: { beginAtZero: true, ticks: { stepSize: 1, precision: 0 }, title: { display: true, text: 'NFT Count' } }
            }
        }
    });
}

function updateStatus(status) {
    statusDot.className = `status-dot ${status}`;
    if (status === 'connected') statusText.textContent = "Connected to Ethereum (WSS)";
    else if (status === 'connecting') statusText.textContent = "Connecting to RPC...";
    else statusText.textContent = "Connection Error";
}

function formatAddress(address) {
    return `${address.substring(0, 6)}...${address.substring(address.length - 4)}`;
}

function addEventRow(type, tokenId, walletAddress, txHash) {
    if (emptyState.style.display !== 'none') emptyState.style.display = 'none';
    const row = document.createElement('tr');
    const timeStr = new Date().toLocaleTimeString();
    const typeClass = type === 'Mint' ? 'type-mint' : 'type-burn';
    row.innerHTML = `
        <td class="${typeClass}">${type}</td>
        <td>#${tokenId.toString()}</td>
        <td><a href="${EXPLORER_URL}/address/${walletAddress}" target="_blank" class="link">${formatAddress(walletAddress)}</a></td>
        <td><a href="${EXPLORER_URL}/tx/${txHash}" target="_blank" class="link">${formatAddress(txHash)}</a></td>
        <td>${timeStr}</td>
    `;
    mintsBody.insertBefore(row, mintsBody.firstChild);
    if (mintsBody.children.length > 50) mintsBody.removeChild(mintsBody.lastChild);
}

function showNotification(type, tokenId, address) {
    const container = document.getElementById('notification-container');
    const notification = document.createElement('div');
    notification.className = `notification ${type.toLowerCase()}`;
    
    const title = type === 'Mint' ? 'NEW NFT MINTED' : 'NFT BURNED';
    const addr = formatAddress(address);
    
    notification.innerHTML = `
        <div class="notification-header">
            <span>[${title}]</span>
            <span class="notification-id">ID: #${tokenId}</span>
        </div>
        <div class="notification-body">
            Wallet: ${addr}
        </div>
    `;
    
    container.appendChild(notification);
    
    // Remove after 5 seconds
    setTimeout(() => {
        notification.classList.add('fade-out');
        setTimeout(() => notification.remove(), 500);
    }, 5000);
}

async function initMirrorContract() {
    if (mirrorContract) return;
    try {
        mirrorContract = new ethers.Contract(MIRROR_ADDRESS, [
            "function totalSupply() view returns (uint256)",
            "function balanceOf(address owner) view returns (uint256)",
            "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)"
        ], provider);
    } catch (e) { console.error("Mirror error", e); }
}

async function updateScarcity() {
    try {
        let currentNftSupply = 0, mintable = 0, unmintable = 0;
        await initMirrorContract();
        if (mirrorContract) {
            const supplyBN = await mirrorContract.totalSupply();
            currentNftSupply = parseInt(supplyBN.toString());
        } else return;
        
        try {
            const MINTABLE_WALLETS = ["0x000000000004444c5dc75cB358380D2e3dE08A90","0x1b337491fb312c3500e1feef56d50bcacee6c7e3","0x23c6f2d70a8af03ba27413fc95c38e89ce6ce89a","0x709cec1b2b9cf5f3229edb515669392a75057d3d","0xd67dee6ab69744b22137d7cd90c504534ff24a5f","0xf62290b1e405f03628a4b6ba025ad5b655cce8a2","0x36c0e9c58c52e261c071dbb8a6ab497990775973"];
            for (const addr of MINTABLE_WALLETS) {
                const erc20BN = await contract.balanceOf(addr);
                const erc20Bal = parseFloat(ethers.utils.formatUnits(erc20BN, 18));
                let nftBal = 0;
                if (mirrorContract) {
                    const nftBN = await mirrorContract.balanceOf(addr);
                    nftBal = parseInt(nftBN.toString());
                }
                mintable += (Math.max(0, erc20Bal - (nftBal * 1000000)) / 1000000);
            }
        } catch (e) { console.warn("Balances error", e); }
        unmintable = Math.max(0, MAX_THEORETICAL_NFTS - currentNftSupply - mintable);
        currentSupplyEl.textContent = currentNftSupply.toLocaleString();
        unmintableNftsEl.textContent = Math.floor(unmintable).toLocaleString();
        updateChart(currentNftSupply, Math.floor(mintable), unmintable);
        lastMintCount = currentNftSupply;
        updateScarcityScore();
    } catch (error) { console.error("Scarcity error", error); }
}

async function init() {
    try {
        setupTabs();
        updateStatus('connecting');
        provider = new ethers.providers.WebSocketProvider(RPC_URL);
        provider.on("error", (tx) => { console.error("Provider Error:", tx); updateStatus('error'); });
        provider.on("block", (blockNumber) => { latestBlockEl.textContent = blockNumber.toString(); });
        contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, provider);
        await updateScarcity();

        let allEvents = [];
        let startBlock = DEPLOY_BLOCK;
        const cachedData = localStorage.getItem('camel_events_cache');
        if (cachedData) {
            try {
                const cache = JSON.parse(cachedData);
                allEvents = cache.events;
                startBlock = cache.lastBlock + 1;
                totalMints = allEvents.filter(e => e.eventType === 'Mint').length;
                totalBurns = allEvents.filter(e => e.eventType === 'Burn').length;
                totalMintsEl.textContent = totalMints.toLocaleString();
                totalBurnsEl.textContent = totalBurns.toLocaleString();
                for (const e of allEvents.slice(-50)) addEventRow(e.eventType, e.tokenId, e.address, e.transactionHash);
                renderActivityChart(allEvents);
            } catch (e) { localStorage.removeItem('camel_events_cache'); }
        }

        totalMintsEl.textContent = totalMints > 0 ? totalMints.toLocaleString() : '...';
        totalBurnsEl.textContent = totalBurns > 0 ? totalBurns.toLocaleString() : '...';
        const loadingRow = document.createElement('tr');
        loadingRow.id = "loading-row";
        loadingRow.innerHTML = `<td colspan="5" style="text-align:center; padding: 20px; color: #888; font-style: italic;">⏳ Syncing from block ${startBlock.toLocaleString()}...</td>`;
        mintsBody.appendChild(loadingRow);

        try {
            if (mirrorContract) {
                const currentBlock = await provider.getBlockNumber();
                if (startBlock <= currentBlock) {
                    const CHUNK_SIZE = 5000;
                    for (let s = startBlock; s <= currentBlock; s += CHUNK_SIZE * 3) {
                        const batch = [];
                        for (let k = 0; k < 3; k++) {
                            const bStart = s + (k * CHUNK_SIZE);
                            if (bStart > currentBlock) break;
                            batch.push([bStart, Math.min(bStart + CHUNK_SIZE - 1, currentBlock)]);
                        }
                        await Promise.all(batch.map(async ([start, end]) => {
                            const [m, b] = await Promise.all([
                                mirrorContract.queryFilter(mirrorContract.filters.Transfer(ethers.constants.AddressZero, null, null), start, end),
                                mirrorContract.queryFilter(mirrorContract.filters.Transfer(null, ethers.constants.AddressZero, null), start, end)
                            ]);
                            for (let e of m) allEvents.push({ eventType: 'Mint', blockNumber: e.blockNumber, tokenId: e.args.tokenId.toString(), address: e.args.to, transactionHash: e.transactionHash });
                            for (let e of b) allEvents.push({ eventType: 'Burn', blockNumber: e.blockNumber, tokenId: e.args.tokenId.toString(), address: e.args.from, transactionHash: e.transactionHash });
                        }));
                    }
                    allEvents.sort((a, b) => a.blockNumber - b.blockNumber);
                    localStorage.setItem('camel_events_cache', JSON.stringify({ events: allEvents, lastBlock: currentBlock }));
                }
                document.getElementById('loading-row')?.remove();
                mintsBody.innerHTML = '';
                totalMints = 0; totalBurns = 0;
                for (const e of allEvents) if (e.eventType === 'Mint') totalMints++; else totalBurns++;
                for (const e of allEvents.slice(-50).reverse()) addEventRow(e.eventType, e.tokenId, e.address, e.transactionHash);
                totalMintsEl.textContent = totalMints.toLocaleString();
                totalBurnsEl.textContent = totalBurns.toLocaleString();
                renderActivityChart(allEvents);
            }
        } catch (e) { console.warn("Fetch error", e); }

        if (mirrorContract) {
            mirrorContract.on(mirrorContract.filters.Transfer(ethers.constants.AddressZero, null, null), (f, t, id, ev) => {
                totalMints++; totalMintsEl.textContent = totalMints.toLocaleString();
                addEventRow('Mint', id, t, ev.transactionHash);
                showNotification('Mint', id, t);
                updateScarcity();
            });
            mirrorContract.on(mirrorContract.filters.Transfer(null, ethers.constants.AddressZero, null), (f, t, id, ev) => {
                totalBurns++; totalBurnsEl.textContent = totalBurns.toLocaleString();
                addEventRow('Burn', id, f, ev.transactionHash);
                showNotification('Burn', id, f);
                updateScarcity();
            });
        }
        updateStatus('connected');
        fetchMarketData();
        setInterval(fetchMarketData, 30000);
    } catch (error) { updateStatus('error'); }
}

async function fetchMarketData() {
    let ethPriceUsd = 0, impliedFloorEth = 0;
    try {
        const res = await fetch("https://api.dexscreener.com/latest/dex/tokens/0x000Caba1002917B27300d7b67Be2d1C51B93bF00");
        const data = await res.json();
        if (data.pairs?.[0]) {
            const p = data.pairs[0], pUsd = parseFloat(p.priceUsd), nP = parseFloat(p.priceNative || 0);
            if (nP > 0) ethPriceUsd = pUsd / nP;
            impliedFloorEth = nP * 1000000;
            document.getElementById('token-price').textContent = '$' + pUsd.toFixed(6);
            document.getElementById('implied-nft-price').textContent = '$' + (pUsd * 1000000).toLocaleString(undefined, {minimumFractionDigits: 2});
            document.getElementById('market-cap').textContent = '$' + (p.marketCap ? p.marketCap.toLocaleString() : '---');
            document.getElementById('vol-24h').textContent = '$' + (p.volume.h24 ? p.volume.h24.toLocaleString() : '---');
            document.getElementById('implied-floor-eth').textContent = impliedFloorEth.toFixed(4) + ' ETH';
            document.getElementById('implied-floor-usd').textContent = '$' + (pUsd * 1000000).toLocaleString(undefined, {minimumFractionDigits: 2});
        }
    } catch (e) {}

    try {
        const url = "https://api.opensea.io/api/v2/collections/camelcabal/stats";
        let osData = null;
        try {
            const r = await fetch(`https://corsproxy.io/?${encodeURIComponent(url)}`);
            if (r.ok) osData = await r.json();
        } catch (e) {}
        if (!osData) {
            try {
                const r = await fetch(`https://api.allorigins.win/get?url=${encodeURIComponent(url)}`);
                const j = await r.json();
                if (j.contents) osData = JSON.parse(j.contents);
            } catch (e) {}
        }
        if (osData?.total?.floor_price != null) {
            const f = osData.total.floor_price;
            lastOsFloor = f; lastImpliedFloor = impliedFloorEth;
            updateScarcityScore();
            document.getElementById('os-floor-eth').textContent = f.toFixed(4) + ' ETH';
            document.getElementById('os-floor-usd').textContent = ethPriceUsd > 0 ? '$' + (f * ethPriceUsd).toLocaleString(undefined, {minimumFractionDigits: 2}) : '---';
            const sig = document.getElementById('floor-signal-val'), desc = document.getElementById('floor-signal-desc');
            if (impliedFloorEth > 0) {
                const sp = ((f - impliedFloorEth) / impliedFloorEth) * 100;
                if (sp > 3) { sig.textContent = `+${sp.toFixed(1)}% Premium`; sig.className = 'floor-val signal-premium'; desc.textContent = 'NFT > Token'; }
                else if (sp < -3) { sig.textContent = `${sp.toFixed(1)}% Discount`; sig.className = 'floor-val signal-discount'; desc.textContent = 'Buy tokens'; }
                else { sig.textContent = `~${sp.toFixed(1)}% Fair`; sig.className = 'floor-val signal-neutral'; desc.textContent = 'NFT ≈ Token'; }
            }
        } else throw new Error();
    } catch (e) {
        document.getElementById('os-floor-eth').textContent = 'API Lag';
        document.getElementById('os-floor-usd').textContent = 'Retrying...';
    }
}

function updateScarcityScore() {
    if (lastMintCount === 0) return;
    const abs = (lastMintCount / MAX_THEORETICAL_NFTS) * 75;
    let prem = 0;
    if (lastOsFloor > 0 && lastImpliedFloor > 0) prem = Math.max(0, Math.min(25, ((lastOsFloor - lastImpliedFloor) / lastImpliedFloor) * 100));
    const score = Math.min(100, Math.round(abs + prem));
    document.getElementById('scarcity-score-val').textContent = score;
    document.getElementById('score-fill').style.width = score + '%';
    const tag = document.getElementById('score-status');
    if (score < 35) { tag.textContent = 'ABUNDANT'; tag.style.backgroundColor = '#888'; }
    else if (score < 65) { tag.textContent = 'BALANCED'; tag.style.backgroundColor = '#f0ad4e'; }
    else if (score < 85) { tag.textContent = 'SCARCE'; tag.style.backgroundColor = '#007a33'; }
    else { tag.textContent = 'HYPER-SCARCE'; tag.style.backgroundColor = '#d9534f'; }
}

document.addEventListener("DOMContentLoaded", init);
