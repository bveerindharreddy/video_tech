import React from 'react';

// Hands a link to the guest's own messaging apps. Nothing is sent by Vivent:
// each button opens WhatsApp, the mail client or the SMS app with the message
// filled in, and the host presses send there.
export function shareTargets(message: string, url: string, contact = '') {
  const text = `${message}\n${url}`;
  const trimmed = contact.trim();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) ? trimmed : '';
  const phone = !email && /^\+?[\d\s().-]{7,}$/.test(trimmed) ? trimmed.replace(/[^\d+]/g, '') : '';
  return {
    whatsapp: `https://wa.me/${phone.replace('+', '')}?text=${encodeURIComponent(text)}`,
    email: `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(message)}&body=${encodeURIComponent(text)}`,
    sms: `sms:${phone}?&body=${encodeURIComponent(text)}`
  };
}

export function ShareLinks({ message, url, contact }: { message: string; url: string; contact?: string }) {
  const targets = shareTargets(message, url, contact);
  return <span className="share-links">
    <a className="button-link" href={targets.whatsapp} target="_blank" rel="noreferrer">WhatsApp</a>
    <a className="button-link" href={targets.email}>Email</a>
    <a className="button-link" href={targets.sms}>SMS</a>
  </span>;
}
