import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const srcDir = './src';
const distFile = './dist/index.html';

function getLatestModified(dir) {
    let latest = 0;
    try {
        const files = fs.readdirSync(dir);
        for (const file of files) {
            const fullPath = path.join(dir, file);
            const stat = fs.statSync(fullPath);
            if (stat.isDirectory()) {
                latest = Math.max(latest, getLatestModified(fullPath));
            } else {
                latest = Math.max(latest, stat.mtimeMs);
            }
        }
    } catch (e) {
        // Ignore errors if directory doesn't exist
    }
    return latest;
}

try {
    if (!fs.existsSync(distFile)) {
        console.log('[AVARA] No previous build found. Building for the first time...');
        execSync('npm run build', { stdio: 'inherit' });
    } else {
        const latestSrc = getLatestModified(srcDir);
        const distStat = fs.statSync(distFile).mtimeMs;
        
        if (latestSrc > distStat) {
            console.log('[AVARA] Code changes detected in src/. Rebuilding...');
            execSync('npm run build', { stdio: 'inherit' });
        } else {
            console.log('[AVARA] No code changes detected. Skipping build (Fast Start).');
        }
    }
} catch (error) {
    console.error('[AVARA] Build failed:', error.message);
    process.exit(1);
}
