require('dotenv').config();
const axios = require('axios');
const readline = require('readline');

const API_KEY = process.env.UPSTOX_API_KEY;
const API_SECRET = process.env.UPSTOX_API_SECRET;
const REDIRECT_URI = process.env.UPSTOX_REDIRECT_URI;

// Step 1: Build the login URL
const loginUrl = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${API_KEY}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;

console.log('\n--- STEP 1 ---');
console.log('Open this URL in your browser and log in with your Upstox credentials:\n');
console.log(loginUrl);
console.log('\nAfter logging in, Upstox will try to redirect you to your Redirect URL.');
console.log('It will look like: https://example.com/callback?code=SOMETHING');
console.log('Copy the "code" value from that URL (everything after "code=" and before any "&").\n');

// Step 2: Ask user to paste the code
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

rl.question('Paste the code here: ', async (code) => {
  try {
    const response = await axios.post(
      'https://api.upstox.com/v2/login/authorization/token',
      new URLSearchParams({
        code: code.trim(),
        client_id: API_KEY,
        client_secret: API_SECRET,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code'
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );

    console.log('\n--- SUCCESS ---');
    console.log('Your access token (valid until ~3:30 AM tonight):\n');
    console.log(response.data.access_token);
    console.log('\nSave this into your .env file as UPSTOX_ACCESS_TOKEN=... to use it in the bot.');
  } catch (err) {
    console.error('\n--- ERROR ---');
    console.error(err.response ? err.response.data : err.message);
  } finally {
    rl.close();
  }
});