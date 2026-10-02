const fs = require('node:fs');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const [domain, publicIp, relayIp, email] = process.argv.slice(2);
if (!domain || !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain) || net.isIP(publicIp) !== 4 || net.isIP(relayIp) !== 4 || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email || '') || /[\r\n]/.test(email)) {
  console.error('Usage: node scripts/prepare-internet.js stream.example.com PUBLIC_IPV4 SERVER_INTERFACE_IPV4 admin@example.com');
  process.exit(1);
}
const secret = () => randomBytes(32).toString('hex');
const values = { PUBLIC_DOMAIN: domain.toLowerCase(), PUBLIC_IP: publicIp, TURN_RELAY_IP: relayIp, TLS_EMAIL: email, POSTGRES_PASSWORD: secret(), JWT_SECRET: secret(), ADMIN_TOKEN: secret(), BOOTSTRAP_PUBLISHER_API_KEY: secret(), TURN_SHARED_SECRET: secret() };
fs.writeFileSync('.env.internet', Object.entries(values).map(([key,value]) => `${key}=${value}`).join('\n')+'\n', { mode: 0o600, flag: 'wx' });
console.log('Created .env.internet with unique secrets. Keep it on the deployment server; it is excluded from Git and Docker build context.');
