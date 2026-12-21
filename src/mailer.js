const nodemailer = require('nodemailer');

// Account email (password reset, address confirmation). Configure with
// SMTP_URL, e.g. smtps://user:pass@smtp.example.com:465, and MAIL_FROM.
// Without SMTP_URL nothing is sent: outside production the message is logged
// so a developer can follow the link; in production it is dropped and an
// administrator issues reset links from the admin dashboard instead.
const outbox = []; // test runs read sent mail from here
let transport;

const configured = () => Boolean(process.env.SMTP_URL);

async function send({ to, subject, text }) {
  if (process.env.NODE_ENV === 'test') { outbox.push({ to, subject, text }); return; }
  if (!process.env.SMTP_URL) {
    if (process.env.NODE_ENV !== 'production') console.log(`[mail] SMTP_URL not set; message for ${to}: ${subject}\n${text}`);
    return;
  }
  transport ||= nodemailer.createTransport(process.env.SMTP_URL);
  await transport.sendMail({ from: process.env.MAIL_FROM || 'Vivent <no-reply@localhost>', to, subject, text });
}

module.exports = { configured, send, outbox };
