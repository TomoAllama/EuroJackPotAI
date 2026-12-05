import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const csvPath = path.resolve(rootDir, args.find(arg => !arg.startsWith("--")) || "data/eurojackpot-last-5-years.csv");
const dryRun = args.includes("--dry-run");
const yearsArg = args.find(arg => arg.startsWith("--years="));
const yearsBack = yearsArg ? Number(yearsArg.split("=")[1]) : 5;
const fromArg = args.find(arg => arg.startsWith("--from="));
const fromDate = fromArg ? parseDate(fromArg.split("=")[1]) : yearsAgo(yearsBack);
const MODEL_VERSION = "network-frequency-transition-v4";

const serviceAccountPath = path.resolve(rootDir, "serviceAccountKey.json");
let admin;

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

async function main() {
    if (!fs.existsSync(csvPath)) {
        throw new Error(`Nie znaleziono pliku CSV: ${csvPath}`);
    }

    const rows = parseCsv(fs.readFileSync(csvPath, "utf8"));
    const draws = rows
        .map(normalizeDraw)
        .filter(draw => draw.dateObj >= fromDate)
        .sort((a, b) => b.dateObj - a.dateObj);

    if (!draws.length) {
        throw new Error("CSV nie zawiera poprawnych losowan z wybranego zakresu.");
    }

    const stats = buildStats(draws);
    const generatedSets = generateRecommendedSets(stats, 12);

    console.log(`Zakres od: ${formatDate(fromDate)}`);
    console.log(`Poprawne losowania do importu: ${draws.length}`);
    console.log(`Najnowsze losowanie: ${draws[0].date}`);
    console.log(`Najstarsze losowanie: ${draws[draws.length - 1].date}`);

    if (dryRun) {
        console.log("Tryb dry-run: nic nie zapisano do Firestore.");
        console.log(JSON.stringify({
            hotNumbers: stats.hotNumbers,
            coldNumbers: stats.coldNumbers,
            hotEuroNumbers: stats.hotEuroNumbers,
            sampleGeneratedSet: generatedSets[0]
        }, null, 2));
        return;
    }

    if (!fs.existsSync(serviceAccountPath)) {
        throw new Error([
            "Brakuje serviceAccountKey.json.",
            "Pobierz go z Firebase Console: Project settings > Service accounts > Generate new private key.",
            "Zapisz plik jako serviceAccountKey.json w katalogu projektu."
        ].join("\n"));
    }

    const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, "utf8"));
    const firebaseAdmin = await import("firebase-admin");
    admin = firebaseAdmin.default || firebaseAdmin;

    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id
    });

    const db = admin.firestore();
    await uploadDraws(db, draws);
    await uploadStats(db, stats, generatedSets);

    console.log("Import zakonczony.");
}

async function uploadDraws(db, draws) {
    let batch = db.batch();
    let operationCount = 0;
    let total = 0;

    for (const draw of draws) {
        const ref = db.collection("draws").doc(draw.date);
        batch.set(ref, {
            date: draw.date,
            drawNumber: draw.drawNumber,
            numbers: draw.numbers,
            euro: draw.euro,
            sum: sum(draw.numbers),
            source: "csv-import",
            importedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        operationCount += 1;
        total += 1;

        if (operationCount === 450) {
            await batch.commit();
            batch = db.batch();
            operationCount = 0;
        }
    }

    if (operationCount > 0) await batch.commit();
    console.log(`Zapisano/zaaktualizowano losowania: ${total}`);
}

async function uploadStats(db, stats, generatedSets) {
    await db.collection("stats").doc("current").set({
        ...stats,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    await db.collection("generatedSets").doc("current").set({
        sets: generatedSets,
        strategy: MODEL_VERSION,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    console.log("Zapisano stats/current i generatedSets/current.");
}

function normalizeDraw(row) {
    const dateObj = parseDate(row.date);
    const numbers = [row.n1, row.n2, row.n3, row.n4, row.n5].map(toNumber).sort((a, b) => a - b);
    const euro = [row.e1, row.e2].map(toNumber).sort((a, b) => a - b);
    const drawNumber = row.drawNumber ? toNumber(row.drawNumber) : null;

    assertValidDate(dateObj, row.date);
    assertUniqueRange(numbers, 5, 1, 50, row.date);
    assertUniqueRange(euro, 2, 1, 12, row.date);

    return {
        date: formatDate(dateObj),
        dateObj,
        drawNumber,
        numbers,
        euro,
        jackpot: row.jackpot || null
    };
}

function buildStats(draws) {
    const mainFrequency = buildFrequency(draws, "numbers", 50);
    const euroFrequency = buildFrequency(draws, "euro", 12);
    const lastSeen = buildLastSeen(draws);
    const sums = draws.map(draw => sum(draw.numbers));
    const pairStats = buildCombinationStats(draws, 2, 30);
    const tripleStats = buildCombinationStats(draws, 3, 20);
    const quadStats = buildCombinationStats(draws, 4, 12);

    return {
        drawsCount: draws.length,
        latestDrawDate: draws[0].date,
        latestDrawNumbers: draws[0].numbers,
        latestDrawEuro: draws[0].euro,
        oldestDrawDate: draws[draws.length - 1].date,
        mainFrequency,
        euroFrequency,
        hotNumbers: rankByCount(mainFrequency, false, 10),
        coldNumbers: rankByCount(mainFrequency, true, 10),
        hotEuroNumbers: rankByCount(euroFrequency, false, 5),
        coldEuroNumbers: rankByCount(euroFrequency, true, 5),
        overdueNumbers: rankOverdue(lastSeen.main, 10),
        overdueEuroNumbers: rankOverdue(lastSeen.euro, 5),
        topPairs: pairStats.slice(0, 20).map(({ combo, count }) => ({ pair: combo, count })),
        pairStats,
        tripleStats,
        quadStats,
        transitionStats: buildTransitionStats(draws, "numbers", 70),
        euroTransitionStats: buildTransitionStats(draws, "euro", 36),
        jumpStats: buildJumpStats(draws, 50),
        sumBuckets: buildDistribution(draws, draw => getSumBucketLabel(sum(draw.numbers)), getSumBucketLabels()),
        parityDistribution: buildDistribution(draws, draw => `${draw.numbers.filter(number => number % 2 === 0).length} parz.`, ["0 parz.", "1 parz.", "2 parz.", "3 parz.", "4 parz.", "5 parz."]),
        highLowDistribution: buildDistribution(draws, draw => {
            const high = draw.numbers.filter(number => number > 25).length;
            return `${5 - high}/${high}`;
        }, ["5/0", "4/1", "3/2", "2/3", "1/4", "0/5"]),
        decadeCoverage: buildDistribution(draws, draw => `${countOccupiedDecades(draw.numbers)} dek.`, ["1 dek.", "2 dek.", "3 dek.", "4 dek.", "5 dek."]),
        consecutiveDistribution: buildDistribution(draws, draw => `${Math.min(countClosePairs(draw.numbers, 1), 3)} par`, ["0 par", "1 par", "2 par", "3 par"]),
        repeatDistribution: buildRepeatDistribution(draws),
        sumStats: {
            min: Math.min(...sums),
            max: Math.max(...sums),
            average: round(sums.reduce((total, value) => total + value, 0) / sums.length)
        }
    };
}

function generateRecommendedSets(stats, count) {
    const mainItems = buildWeightedItemsFromStats(stats.mainFrequency, stats.overdueNumbers, 50, stats, false);
    const euroItems = buildWeightedItemsFromStats(stats.euroFrequency, stats.overdueEuroNumbers, 12, stats, true);
    const targetCount = Math.max(1, Number(count) || 1);
    const candidateCount = Math.max(600, targetCount * 110);
    const candidates = [];
    const seen = new Set();
    let attempts = 0;

    while (candidates.length < candidateCount && attempts < candidateCount * 8) {
        attempts += 1;
        const numbers = weightedPick(mainItems, 5).sort((a, b) => a - b);
        const euro = weightedPick(euroItems, 2).sort((a, b) => a - b);
        const key = `${numbers.join("-")}|${euro.join("-")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const score = scoreSet(numbers, euro, stats);

        candidates.push({
            id: candidates.length + 1,
            numbers,
            euro,
            score,
            modelVersion: MODEL_VERSION,
            createdAt: new Date().toISOString()
        });
    }

    return selectDiverseSets(candidates, targetCount, stats);
}

function buildWeightedItemsFromStats(frequency = [], overdue = [], max, stats = {}, euro = false) {
    const frequencyMap = new Map(frequency.map(item => [Number(item.number), Number(item.count) || 0]));
    const overdueMap = new Map((overdue || []).map(item => [Number(item.number), Number(item.drawsAgo) || 0]));

    return Array.from({ length: max }, (_, index) => {
        const number = index + 1;
        const count = frequencyMap.get(number) || 0;
        const overdueScore = Math.min(overdueMap.get(number) || 0, 16);
        const networkBoost = euro
            ? transitionPotentialForNumber(number, stats.latestDrawEuro, stats.euroTransitionStats) * 8
            : transitionPotentialForNumber(number, stats.latestDrawNumbers, stats.transitionStats) * 10
                + jumpPotentialForNumber(number, stats.latestDrawNumbers, stats.jumpStats) * 5;
        const repeatBoost = euro
            ? (stats.latestDrawEuro || []).includes(number) ? 0.8 : 0
            : (stats.latestDrawNumbers || []).includes(number) ? 1.1 : 0;

        return {
            number,
            weight: Math.max(1, 1 + count + overdueScore * 0.7 + networkBoost + repeatBoost)
        };
    });
}

function scoreSet(numbers, euro, stats) {
    const features = getSetFeatures(numbers, euro, stats);
    const strategyScore = weightedScore([
        [1 - Math.abs(features.hotScore - 0.52), 0.34],
        [features.overdueScore, 0.20],
        [features.sumScore, 0.22],
        [features.balanceScore, 0.14],
        [features.spreadScore, 0.10]
    ]);
    const profileScore = weightedScore([
        [features.sumProfileScore, 0.24],
        [features.parityProfileScore, 0.20],
        [features.highLowProfileScore, 0.18],
        [features.decadeProfileScore, 0.16],
        [features.consecutiveProfileScore, 0.10],
        [features.comboScore, 0.12],
        [features.networkScore, 0.18]
    ]);
    const finalScore = weightedScore([
        [strategyScore, 0.42],
        [profileScore, 0.31],
        [features.popularityScore, 0.17],
        [features.networkScore, 0.04],
        [features.spreadScore, 0.06]
    ]);

    return round(52 + clamp(finalScore, 0, 1) * 45);
}

function getSetFeatures(numbers, euro, stats) {
    const setSum = sum(numbers);
    const avgSum = stats.sumStats?.average || 125;
    const hotScore = (
        normalizeFrequencyScore(numbers, stats.mainFrequency, 50) * 0.72
        + normalizeFrequencyScore(euro, stats.euroFrequency, 12) * 0.28
    );
    const evenCount = numbers.filter(number => number % 2 === 0).length;
    const highCount = numbers.filter(number => number > 25).length;
    const consecutiveCount = countClosePairs(numbers, 1);
    const decadeCount = countOccupiedDecades(numbers);
    const popularityRisk = estimatePopularityRisk(numbers, euro);
    const transitionScore = historicalTransitionScore(numbers, stats.latestDrawNumbers, stats.transitionStats);
    const euroTransitionScore = historicalTransitionScore(euro, stats.latestDrawEuro, stats.euroTransitionStats);
    const repeatPatternScore = repeatPatternScoreForSet(numbers, stats);
    const jumpScore = historicalJumpScore(numbers, stats.latestDrawNumbers, stats.jumpStats);
    const networkScore = weightedScore([
        [transitionScore, 0.42],
        [repeatPatternScore, 0.24],
        [jumpScore, 0.22],
        [euroTransitionScore, 0.12]
    ]);

    return {
        hotScore,
        coldScore: 1 - hotScore,
        overdueScore: (
            normalizeOverdueScore(numbers, stats.overdueNumbers, 18) * 0.72
            + normalizeOverdueScore(euro, stats.overdueEuroNumbers, 12) * 0.28
        ),
        sumScore: 1 - clamp(Math.abs(setSum - avgSum) / 55, 0, 1),
        balanceScore: 1 - clamp(Math.abs(evenCount - 2.5) / 2.5, 0, 1),
        spreadScore: normalizeSpreadScore(numbers),
        sumProfileScore: distributionScore(stats.sumBuckets, getSumBucketLabel(setSum)),
        parityProfileScore: distributionScore(stats.parityDistribution, `${evenCount} parz.`),
        highLowProfileScore: distributionScore(stats.highLowDistribution, `${5 - highCount}/${highCount}`),
        decadeProfileScore: distributionScore(stats.decadeCoverage, `${decadeCount} dek.`),
        consecutiveProfileScore: distributionScore(stats.consecutiveDistribution, `${Math.min(consecutiveCount, 3)} par`),
        comboScore: historicalCombinationScore(numbers, stats),
        transitionScore,
        euroTransitionScore,
        repeatPatternScore,
        jumpScore,
        networkScore,
        popularityScore: 1 - popularityRisk,
        popularityRisk
    };
}

function overdueBonus(items, number) {
    const found = items.find(item => item.number === number);
    return found ? Math.min(found.drawsAgo, 12) * 0.35 : 0;
}

function buildFrequency(draws, key, max) {
    const counts = new Map(Array.from({ length: max }, (_, index) => [index + 1, 0]));

    draws.forEach(draw => {
        draw[key].forEach(number => counts.set(number, counts.get(number) + 1));
    });

    return Array.from(counts, ([number, count]) => ({ number, count }));
}

function buildLastSeen(draws) {
    const main = new Map();
    const euro = new Map();

    draws.forEach((draw, index) => {
        draw.numbers.forEach(number => {
            if (!main.has(number)) main.set(number, index);
        });
        draw.euro.forEach(number => {
            if (!euro.has(number)) euro.set(number, index);
        });
    });

    return { main, euro };
}

function buildPairs(draws) {
    const counts = new Map();

    draws.forEach(draw => {
        for (let i = 0; i < draw.numbers.length; i += 1) {
            for (let j = i + 1; j < draw.numbers.length; j += 1) {
                const key = `${draw.numbers[i]}-${draw.numbers[j]}`;
                counts.set(key, (counts.get(key) || 0) + 1);
            }
        }
    });

    return Array.from(counts, ([pair, count]) => ({ pair, count }))
        .sort((a, b) => b.count - a.count);
}

function selectDiverseSets(candidates, count, stats) {
    const pool = [...candidates].sort((a, b) => b.score - a.score);
    const selected = [];

    while (selected.length < count && pool.length) {
        let bestIndex = 0;
        let bestValue = -Infinity;

        pool.slice(0, Math.min(pool.length, 160)).forEach((candidate, index) => {
            const diversityPenalty = selected.length ? average(selected.map(set => setOverlapScore(candidate, set))) : 0;
            const features = getSetFeatures(candidate.numbers, candidate.euro, stats);
            const value = candidate.score - diversityPenalty * 18 - features.popularityRisk * 4;
            if (value > bestValue) {
                bestValue = value;
                bestIndex = index;
            }
        });

        const [chosen] = pool.splice(bestIndex, 1);
        selected.push({
            ...chosen,
            id: selected.length + 1,
            score: round(Math.max(50, bestValue))
        });
    }

    return selected;
}

function setOverlapScore(a, b) {
    const mainOverlap = a.numbers.filter(number => b.numbers.includes(number)).length / 5;
    const euroOverlap = a.euro.filter(number => b.euro.includes(number)).length / 2;
    return mainOverlap * 0.75 + euroOverlap * 0.25;
}

function buildCombinationStats(draws, size, limit) {
    const counts = new Map();

    draws.forEach(draw => {
        getCombinations(draw.numbers, size).forEach(combo => {
            const key = combo.join("-");
            counts.set(key, (counts.get(key) || 0) + 1);
        });
    });

    return Array.from(counts, ([combo, count]) => ({ combo, count }))
        .sort((a, b) => b.count - a.count || a.combo.localeCompare(b.combo))
        .slice(0, limit);
}

function getCombinations(values, size, start = 0, prefix = [], result = []) {
    if (prefix.length === size) {
        result.push(prefix);
        return result;
    }

    for (let index = start; index <= values.length - (size - prefix.length); index += 1) {
        getCombinations(values, size, index + 1, [...prefix, values[index]], result);
    }

    return result;
}

function buildTransitionStats(draws, key, limit) {
    const counts = new Map();

    for (let index = 0; index < draws.length - 1; index += 1) {
        const current = draws[index][key] || [];
        const previous = draws[index + 1][key] || [];
        previous.forEach(source => {
            current.forEach(target => {
                const link = `${source}-${target}`;
                counts.set(link, (counts.get(link) || 0) + 1);
            });
        });
    }

    return Array.from(counts, ([link, count]) => {
        const [source, target] = link.split("-").map(Number);
        return { source, target, count };
    })
        .sort((a, b) => b.count - a.count || a.source - b.source || a.target - b.target)
        .slice(0, limit);
}

function buildJumpStats(draws, limit) {
    const counts = new Map();

    for (let index = 0; index < draws.length - 1; index += 1) {
        const current = draws[index].numbers || [];
        const previous = draws[index + 1].numbers || [];
        previous.forEach(source => {
            current.forEach(target => {
                const delta = target - source;
                if (delta === 0 || Math.abs(delta) > 18) return;
                counts.set(delta, (counts.get(delta) || 0) + 1);
            });
        });
    }

    return Array.from(counts, ([delta, count]) => ({ delta, count }))
        .sort((a, b) => b.count - a.count || Math.abs(a.delta) - Math.abs(b.delta))
        .slice(0, limit);
}

function buildRepeatDistribution(draws) {
    const labels = ["0 powt.", "1 powt.", "2 powt.", "3 powt.", "4 powt.", "5 powt."];
    const counts = new Map(labels.map(label => [label, 0]));

    for (let index = 0; index < draws.length - 1; index += 1) {
        const current = new Set(draws[index].numbers || []);
        const previous = draws[index + 1].numbers || [];
        const repeats = previous.filter(number => current.has(number)).length;
        const label = `${repeats} powt.`;
        counts.set(label, (counts.get(label) || 0) + 1);
    }

    const total = Math.max(draws.length - 1, 0);
    return Array.from(counts, ([label, count]) => ({
        label,
        count,
        ratio: total ? Math.round((count / total) * 1000) / 10 : 0
    }));
}

function buildDistribution(draws, getLabel, labels) {
    const counts = new Map(labels.map(label => [label, 0]));
    draws.forEach(draw => {
        const label = getLabel(draw);
        counts.set(label, (counts.get(label) || 0) + 1);
    });
    return Array.from(counts, ([label, count]) => ({
        label,
        count,
        ratio: draws.length ? Math.round((count / draws.length) * 1000) / 10 : 0
    }));
}

function getSumBucketLabels() {
    return ["15-74", "75-99", "100-124", "125-149", "150-174", "175-250"];
}

function getSumBucketLabel(value) {
    if (value < 75) return "15-74";
    if (value < 100) return "75-99";
    if (value < 125) return "100-124";
    if (value < 150) return "125-149";
    if (value < 175) return "150-174";
    return "175-250";
}

function countClosePairs(numbers, distance) {
    const sorted = [...numbers].sort((a, b) => a - b);
    return sorted.slice(1).filter((number, index) => number - sorted[index] <= distance).length;
}

function countOccupiedDecades(numbers) {
    return new Set(numbers.map(number => Math.floor((number - 1) / 10))).size;
}

function historicalCombinationScore(numbers, stats) {
    const pairScore = combinationMatchScore(numbers, stats.pairStats, 2);
    const tripleScore = combinationMatchScore(numbers, stats.tripleStats, 3);
    const quadScore = combinationMatchScore(numbers, stats.quadStats, 4);
    return weightedScore([
        [pairScore, 0.58],
        [tripleScore, 0.30],
        [quadScore, 0.12]
    ]);
}

function combinationMatchScore(numbers, items = [], size) {
    if (!items.length) return 0.45;
    const counts = new Map(items.map(item => [item.combo || item.pair, Number(item.count) || 0]));
    const maxCount = Math.max(...items.map(item => Number(item.count) || 0), 1);
    const combos = getCombinations(numbers, size);
    const score = average(combos.map(combo => (counts.get(combo.join("-")) || 0) / maxCount));
    return clamp(score * 0.8 + 0.2, 0, 1);
}

function historicalTransitionScore(values, latestValues = [], links = []) {
    if (!values.length || !latestValues.length || !links.length) return 0.5;
    return average(values.map(number => transitionPotentialForNumber(number, latestValues, links)));
}

function transitionPotentialForNumber(number, latestValues = [], links = []) {
    if (!latestValues.length || !links.length) return 0.5;
    const latestSet = new Set(latestValues.map(Number));
    const relevant = links.filter(item => latestSet.has(Number(item.source)));
    if (!relevant.length) return 0.5;
    const maxCount = Math.max(...relevant.map(item => Number(item.count) || 0), 1);
    const score = relevant
        .filter(item => Number(item.target) === Number(number))
        .reduce((total, item) => total + (Number(item.count) || 0), 0) / maxCount;
    return clamp(score * 0.82 + 0.18, 0, 1);
}

function repeatPatternScoreForSet(numbers, stats) {
    const latest = stats.latestDrawNumbers || [];
    if (!latest.length) return 0.5;
    const repeatCount = numbers.filter(number => latest.includes(number)).length;
    return distributionScore(stats.repeatDistribution, `${repeatCount} powt.`);
}

function historicalJumpScore(numbers, latestNumbers = [], jumpStats = []) {
    if (!numbers.length || !latestNumbers.length || !jumpStats.length) return 0.5;
    return average(numbers.map(number => jumpPotentialForNumber(number, latestNumbers, jumpStats)));
}

function jumpPotentialForNumber(number, latestNumbers = [], jumpStats = []) {
    if (!latestNumbers.length || !jumpStats.length) return 0.5;
    const maxCount = Math.max(...jumpStats.map(item => Number(item.count) || 0), 1);
    const deltas = new Set(latestNumbers.map(source => Number(number) - Number(source)));
    const score = jumpStats
        .filter(item => deltas.has(Number(item.delta)))
        .reduce((total, item) => total + (Number(item.count) || 0), 0) / maxCount;
    return clamp(score * 0.78 + 0.22, 0, 1);
}

function normalizeFrequencyScore(values, frequency = [], max) {
    const counts = new Map(frequency.map(item => [Number(item.number), Number(item.count) || 0]));
    const allCounts = Array.from({ length: max }, (_, index) => counts.get(index + 1) || 0);
    const minCount = Math.min(...allCounts);
    const maxCount = Math.max(...allCounts);
    const range = Math.max(1, maxCount - minCount);

    return average(values.map(number => ((counts.get(number) || 0) - minCount) / range));
}

function normalizeOverdueScore(values, overdue = [], cap) {
    const overdueMap = new Map(overdue.map(item => [Number(item.number), Number(item.drawsAgo) || 0]));
    return average(values.map(number => clamp((overdueMap.get(number) || 0) / cap, 0, 1)));
}

function normalizeSpreadScore(numbers) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const range = sorted[sorted.length - 1] - sorted[0];
    const closePairs = sorted.slice(1).filter((number, index) => number - sorted[index] <= 2).length;
    const rangeScore = 1 - clamp(Math.abs(range - 32) / 32, 0, 1);
    const gapScore = 1 - clamp(closePairs / 3, 0, 1);

    return rangeScore * 0.65 + gapScore * 0.35;
}

function distributionScore(distribution = [], label) {
    if (!distribution.length) return 0.5;
    const maxCount = Math.max(...distribution.map(item => item.count), 1);
    const found = distribution.find(item => item.label === label);
    return clamp(((found?.count || 0) / maxCount) * 0.85 + 0.15, 0, 1);
}

function estimatePopularityRisk(numbers, euro) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const lowCount = sorted.filter(number => number <= 31).length;
    const veryLowCount = sorted.filter(number => number <= 12).length;
    const highCount = sorted.filter(number => number > 31).length;
    const consecutivePairs = countClosePairs(sorted, 1);
    const closePairs = countClosePairs(sorted, 2);
    const range = sorted[sorted.length - 1] - sorted[0];
    const endingCounts = new Map();

    sorted.forEach(number => {
        const ending = number % 10;
        endingCounts.set(ending, (endingCounts.get(ending) || 0) + 1);
    });

    const repeatedEndings = Math.max(...endingCounts.values());
    const arithmeticLike = sorted.slice(2).filter((number, index) => {
        const gapA = sorted[index + 1] - sorted[index];
        const gapB = number - sorted[index + 1];
        return Math.abs(gapA - gapB) <= 1;
    }).length;
    const euroLow = euro.filter(number => number <= 6).length;

    return clamp(
        lowCount * 0.085
        + veryLowCount * 0.035
        + (highCount === 0 ? 0.16 : 0)
        + consecutivePairs * 0.075
        + closePairs * 0.035
        + (range < 18 ? 0.14 : 0)
        + (repeatedEndings >= 3 ? 0.11 : 0)
        + arithmeticLike * 0.045
        + euroLow * 0.025,
        0,
        1
    );
}

function weightedScore(items) {
    const totalWeight = items.reduce((total, [, weight]) => total + weight, 0);
    if (!totalWeight) return 0;

    return items.reduce((total, [value, weight]) => total + value * weight, 0) / totalWeight;
}

function rankByCount(items, ascending, limit) {
    return [...items]
        .sort((a, b) => ascending ? a.count - b.count : b.count - a.count)
        .slice(0, limit);
}

function rankOverdue(lastSeen, limit) {
    return Array.from(lastSeen, ([number, drawsAgo]) => ({ number, drawsAgo }))
        .sort((a, b) => b.drawsAgo - a.drawsAgo)
        .slice(0, limit);
}

function weightedPick(items, count) {
    const available = [...items];
    const selected = [];

    while (selected.length < count && available.length) {
        const totalWeight = available.reduce((total, item) => total + item.weight, 0);
        let cursor = Math.random() * totalWeight;
        const index = available.findIndex(item => {
            cursor -= item.weight;
            return cursor <= 0;
        });
        const safeIndex = index >= 0 ? index : available.length - 1;
        selected.push(available[safeIndex].number);
        available.splice(safeIndex, 1);
    }

    return selected;
}

function parseCsv(content) {
    const lines = content
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const headers = splitCsvLine(lines.shift());

    return lines.map(line => {
        const values = splitCsvLine(line);
        return Object.fromEntries(headers.map((header, index) => [header, values[index] || ""]));
    });
}

function splitCsvLine(line) {
    const values = [];
    let value = "";
    let quoted = false;

    for (const char of line) {
        if (char === "\"") {
            quoted = !quoted;
        } else if (char === "," && !quoted) {
            values.push(value.trim());
            value = "";
        } else {
            value += char;
        }
    }

    values.push(value.trim());
    return values;
}

function parseDate(value) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00Z`);
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(value)) {
        const [day, month, year] = value.split(".");
        return new Date(`${year}-${month}-${day}T00:00:00Z`);
    }

    return new Date(Number.NaN);
}

function formatDate(date) {
    return date.toISOString().slice(0, 10);
}

function yearsAgo(years) {
    const date = new Date();
    date.setUTCFullYear(date.getUTCFullYear() - years);
    date.setUTCHours(0, 0, 0, 0);
    return date;
}

function assertValidDate(date, rawDate) {
    if (Number.isNaN(date.getTime())) throw new Error(`Niepoprawna data: ${rawDate}`);
}

function assertUniqueRange(values, expectedLength, min, max, date) {
    const unique = new Set(values);
    const valid = values.every(value => Number.isInteger(value) && value >= min && value <= max);

    if (values.length !== expectedLength || unique.size !== expectedLength || !valid) {
        throw new Error(`Niepoprawne liczby dla losowania ${date}: ${values.join(" ")}`);
    }
}

function toNumber(value) {
    return Number(String(value).trim());
}

function sum(values) {
    return values.reduce((total, value) => total + value, 0);
}

function average(values) {
    const clean = values.filter(value => Number.isFinite(value));
    if (!clean.length) return 125;
    return clean.reduce((total, value) => total + value, 0) / clean.length;
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function round(value) {
    return Math.round(value * 100) / 100;
}
