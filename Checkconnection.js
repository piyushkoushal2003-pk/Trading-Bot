require('dotenv').config();
const axios = require('axios');

const ACCESS_TOKEN = process.env.UPSTOX_ACCESS_TOKEN;

async function checkConnection() {
  try {
    console.log('Checking connection to Upstox...\n');

    // Fetch user profile
    const profileRes = await axios.get('https://api.upstox.com/v2/user/profile', {
      headers: {
        'Authorization': `Bearer ${ACCESS_TOKEN}`,
        'Accept': 'application/json'
      }
    });

    console.log('--- SUCCESS: Profile ---');
    console.log('Name:', profileRes.data.data.user_name);
    console.log('Email:', profileRes.data.data.email);
    console.log('User ID:', profileRes.data.data.user_id);

    // Fetch fund balance
    const fundsRes = await axios.get('https://api.upstox.com/v2/user/get-funds-and-margin', {
      headers: {
        'Authorization': `Bearer ${ACCESS_TOKEN}`,
        'Accept': 'application/json'
      }
    });

    console.log('\n--- SUCCESS: Funds ---');
    console.log(JSON.stringify(fundsRes.data.data, null, 2));

    console.log('\nConnection is fully working! Ready for the next step.');
  } catch (err) {
    console.error('\n--- ERROR ---');
    console.error(err.response ? err.response.data : err.message);
    console.error('\nThis usually means the access token is missing, wrong, or expired.');
  }
}

checkConnection();