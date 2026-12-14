const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function loadEnvR2() {
    const envPath = path.join(__dirname, '..', '.env.r2');
    const cfg = {};
    if (fs.existsSync(envPath)) {
        for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#') || !line.includes('=')) continue;
            const idx = line.indexOf('=');
            cfg[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
    }
    return {
        endpoint: process.env.R2_ENDPOINT || cfg.R2_ENDPOINT,
        bucket: process.env.R2_BUCKET || cfg.R2_BUCKET,
        accessKeyId: process.env.R2_ACCESS_KEY_ID || cfg.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || cfg.R2_SECRET_ACCESS_KEY,
        publicDomain: process.env.R2_PUBLIC_DOMAIN || cfg.R2_PUBLIC_DOMAIN || 'ota.absenta.id'
    };
}

function hmac(key, data) {
    return crypto.createHmac('sha256', key).update(data).digest();
}

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function encodeS3Key(key) {
    return key.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

async function uploadToR2(localFile, remoteKey, contentType, cacheControl) {
    const cfg = loadEnvR2();
    if (!cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
        throw new Error('Konfigurasi R2 (.env.r2) belum lengkap.');
    }

    const body = fs.readFileSync(localFile);
    const payloadHash = sha256Hex(body);
    const url = new URL(`${cfg.endpoint.replace(/\/$/, '')}/${cfg.bucket}/${encodeS3Key(remoteKey.replace(/^\/+/, ''))}`);

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const region = 'auto';
    const service = 's3';

    const headers = {
        'host': url.host,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        'content-type': contentType || 'application/octet-stream'
    };
    if (cacheControl) {
        headers['cache-control'] = cacheControl;
    }

    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map(k => `${k}:${headers[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
        'PUT',
        url.pathname,
        '',
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        credentialScope,
        sha256Hex(Buffer.from(canonicalRequest, 'utf8'))
    ].join('\n');

    const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const fetchHeaders = {
        'Authorization': authorization,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        'Content-Type': headers['content-type']
    };
    if (cacheControl) {
        fetchHeaders['Cache-Control'] = cacheControl;
    }

    const res = await fetch(url.toString(), {
        method: 'PUT',
        headers: fetchHeaders,
        body
    });

    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`R2 PUT ${remoteKey} gagal (${res.status}): ${errText}`);
    }

    console.log(`OK: Uploaded ${remoteKey} (${(body.length / 1024 / 1024).toFixed(2)} MB) -> https://${cfg.publicDomain}/${remoteKey.replace(/^\/+/, '')}`);
}

(async () => {
    const args = process.argv.slice(2);
    const localFile = args[0];
    const remoteKey = args[1];
    const contentType = args[2] || 'application/octet-stream';
    const cacheControl = args[3] || '';

    if (!localFile || !remoteKey) {
        console.error('Usage: node r2-upload.js <localFile> <remoteKey> [contentType] [cacheControl]');
        process.exit(1);
    }

    try {
        await uploadToR2(localFile, remoteKey, contentType, cacheControl);
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }
})();
