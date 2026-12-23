require('dotenv').config();
const axios = require('axios');

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

function isTelegramConfigured() {
  return Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID);
}

async function sendAlert(source, errorMessage) {
  const text = `🚨 BOT ALERT 🚨\n\nSource: ${source}\nTime: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST\nIssue: ${errorMessage}`;
  console.error(text);

  if (!isTelegramConfigured()) {
    console.warn('Telegram alert skipped (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set).');
    return;
  }

  try {
    await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      chat_id: TELEGRAM_CHAT_ID,
      text: text
    });
  } catch (err) {
    // If even the alert fails to send, at least log it locally
    console.error('CRITICAL: Could not send alert to Telegram:', err.message);
  }
}

// Catches errors that would otherwise silently crash the script
function setupGlobalErrorHandlers(scriptName) {
  process.on('uncaughtException', async (err) => {
    await sendAlert(scriptName, `Unexpected crash: ${err.message}`);
    process.exit(1);
  });

  process.on('unhandledRejection', async (reason) => {
    await sendAlert(scriptName, `Unhandled promise rejection: ${reason}`);
  });
}

module.exports = { sendAlert, setupGlobalErrorHandlers, isTelegramConfigured };
