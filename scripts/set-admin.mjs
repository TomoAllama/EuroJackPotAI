import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import admin from "firebase-admin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const email = process.argv[2];
const serviceAccountPath = path.resolve(rootDir, "serviceAccountKey.json");

if (!email) {
    console.error("Uzycie: npm run admin:set -- email@example.com");
    process.exit(1);
}

if (!fs.existsSync(serviceAccountPath)) {
    console.error("Brakuje serviceAccountKey.json w katalogu projektu.");
    process.exit(1);
}

const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, "utf8"));

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId: serviceAccount.project_id
});

const user = await admin.auth().getUserByEmail(email);
await admin.firestore().collection("admins").doc(user.uid).set({
    email: user.email,
    role: "admin",
    createdAt: admin.firestore.FieldValue.serverTimestamp()
}, { merge: true });

console.log(`Nadano role admin: ${user.email} (${user.uid})`);
