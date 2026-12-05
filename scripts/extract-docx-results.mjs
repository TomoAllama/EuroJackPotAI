import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const inputPath = path.resolve(rootDir, process.argv[2] || "10yearsResults.docx");
const allOutputPath = path.resolve(rootDir, "data/eurojackpot-all-results.csv");
const lastYearsOutputPath = path.resolve(rootDir, "data/eurojackpot-last-5-years.csv");
const fromDate = parseDate(process.argv.find(arg => arg.startsWith("--from="))?.split("=")[1] || "2021-06-24");

main();

function main() {
    if (!fs.existsSync(inputPath)) {
        throw new Error(`Nie znaleziono pliku DOCX: ${inputPath}`);
    }

    const files = readZip(inputPath);
    const documentXml = files.get("word/document.xml")?.toString("utf8");
    if (!documentXml) throw new Error("DOCX nie zawiera word/document.xml.");

    const rawRows = extractTableRows(documentXml);
    const textRows = rawRows.length ? rawRows : extractParagraphRows(documentXml);
    const draws = textRows
        .map(normalizeRow)
        .filter(Boolean)
        .sort((a, b) => a.drawNumber - b.drawNumber);

    if (!draws.length) {
        throw new Error("Nie udalo sie znalezc wierszy wynikow w DOCX.");
    }

    const uniqueDraws = dedupeDraws(draws);
    const recentDraws = uniqueDraws.filter(draw => parseDate(draw.date) >= fromDate);

    fs.mkdirSync(path.dirname(allOutputPath), { recursive: true });
    fs.writeFileSync(allOutputPath, toCsv(uniqueDraws), "utf8");
    fs.writeFileSync(lastYearsOutputPath, toCsv(recentDraws), "utf8");

    console.log(`Znalezione wiersze: ${draws.length}`);
    console.log(`Unikalne losowania: ${uniqueDraws.length}`);
    console.log(`Zakres pelny: ${uniqueDraws[0].date} - ${uniqueDraws[uniqueDraws.length - 1].date}`);
    console.log(`Zakres od ${formatDate(fromDate)}: ${recentDraws.length}`);
    console.log(`Zapisano: ${path.relative(rootDir, allOutputPath)}`);
    console.log(`Zapisano: ${path.relative(rootDir, lastYearsOutputPath)}`);
}

function extractTableRows(xml) {
    const rows = [];
    const rowMatches = xml.match(/<w:tr[\s\S]*?<\/w:tr>/g) || [];

    rowMatches.forEach(rowXml => {
        const cells = [];
        const cellMatches = rowXml.match(/<w:tc[\s\S]*?<\/w:tc>/g) || [];

        cellMatches.forEach(cellXml => {
            const text = extractText(cellXml).trim();
            if (text) cells.push(text);
        });

        if (cells.length) rows.push(cells);
    });

    return rows;
}

function extractParagraphRows(xml) {
    const paragraphMatches = xml.match(/<w:p[\s\S]*?<\/w:p>/g) || [];
    return paragraphMatches
        .map(paragraphXml => extractText(paragraphXml).trim())
        .filter(Boolean)
        .map(text => splitLooseRow(text));
}

function normalizeRow(row) {
    const values = row.length >= 9 ? row : splitLooseRow(row.join(","));
    const cleaned = values
        .map(value => value.replace(/\s+/g, " ").trim())
        .filter(Boolean);

    const joined = cleaned.join(",");
    const match = joined.match(/(\d{1,4})\D+(\d{1,2}[.-]\d{1,2}[.-]\d{4})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})/);
    if (!match) return null;

    const [, drawNumberRaw, dateRaw, ...numberRaw] = match;
    const date = normalizeDate(dateRaw);
    const numbers = numberRaw.slice(0, 5).map(toNumber);
    const euro = numberRaw.slice(5, 7).map(toNumber);

    if (!isValidDate(date)) return null;
    if (!isValidSet(numbers, 5, 1, 50)) return null;
    if (!isValidSet(euro, 2, 1, 12)) return null;

    return {
        date,
        drawNumber: toNumber(drawNumberRaw),
        numbers: numbers.sort((a, b) => a - b),
        euro: euro.sort((a, b) => a - b),
        jackpot: ""
    };
}

function splitLooseRow(text) {
    return text
        .split(/[\t,;|]+/)
        .map(value => value.trim())
        .filter(Boolean);
}

function extractText(xml) {
    return (xml.match(/<w:t[^>]*>[\s\S]*?<\/w:t>/g) || [])
        .map(textNode => decodeXml(textNode.replace(/<[^>]+>/g, "")))
        .join(" ");
}

function dedupeDraws(draws) {
    const byDate = new Map();
    draws.forEach(draw => byDate.set(draw.date, draw));

    return Array.from(byDate.values()).sort((a, b) => parseDate(a.date) - parseDate(b.date));
}

function toCsv(draws) {
    const header = "date,drawNumber,n1,n2,n3,n4,n5,e1,e2,jackpot";
    const rows = draws.map(draw => [
        draw.date,
        draw.drawNumber || "",
        ...draw.numbers.map(pad),
        ...draw.euro.map(pad),
        draw.jackpot || ""
    ].join(","));

    return `${header}\n${rows.join("\n")}\n`;
}

function normalizeDate(value) {
    const separator = value.includes(".") ? "." : "-";
    const [day, month, year] = value.split(separator).map(part => part.padStart(2, "0"));
    return `${year}-${month}-${day}`;
}

function parseDate(value) {
    return new Date(`${value}T00:00:00Z`);
}

function formatDate(date) {
    return date.toISOString().slice(0, 10);
}

function isValidDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseDate(value).getTime());
}

function isValidSet(values, length, min, max) {
    return values.length === length
        && new Set(values).size === length
        && values.every(value => Number.isInteger(value) && value >= min && value <= max);
}

function toNumber(value) {
    return Number(String(value).replace(/^0+(\d)/, "$1"));
}

function pad(value) {
    return String(value).padStart(2, "0");
}

function decodeXml(value) {
    return value
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&")
        .replaceAll("&quot;", "\"")
        .replaceAll("&apos;", "'");
}

function readZip(zipPath) {
    const buffer = fs.readFileSync(zipPath);
    const files = new Map();
    let offset = 0;

    while (offset < buffer.length - 30) {
        const signature = buffer.readUInt32LE(offset);
        if (signature !== 0x04034b50) {
            offset += 1;
            continue;
        }

        const method = buffer.readUInt16LE(offset + 8);
        const compressedSize = buffer.readUInt32LE(offset + 18);
        const uncompressedSize = buffer.readUInt32LE(offset + 22);
        const fileNameLength = buffer.readUInt16LE(offset + 26);
        const extraLength = buffer.readUInt16LE(offset + 28);
        const fileNameStart = offset + 30;
        const fileNameEnd = fileNameStart + fileNameLength;
        const fileName = buffer.slice(fileNameStart, fileNameEnd).toString("utf8");
        const dataStart = fileNameEnd + extraLength;
        const dataEnd = dataStart + compressedSize;
        const compressed = buffer.slice(dataStart, dataEnd);

        if (method === 0) {
            files.set(fileName, compressed);
        } else if (method === 8) {
            files.set(fileName, zlib.inflateRawSync(compressed, { finishFlush: zlib.constants.Z_SYNC_FLUSH }));
        } else if (uncompressedSize === 0) {
            files.set(fileName, Buffer.alloc(0));
        }

        offset = dataEnd;
    }

    return files;
}
