const { randomBytes, scrypt: derive, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(derive);
async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  return `${salt}:${hash.toString('hex')}`;
}
async function verifyPassword(password, encoded) {
  const [salt, value] = (encoded || '00000000000000000000000000000000:' + '00'.repeat(64)).split(':');
  const hash = await scrypt(password, salt, 64);
  const expected = Buffer.from(value, 'hex');
  return expected.length === hash.length && timingSafeEqual(expected, hash);
}
module.exports = { hashPassword, verifyPassword };
