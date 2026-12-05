# Prompt: configure the Privy app

Configure the existing Privy app **"Ethereum Odds Network"** in the Privy dashboard (dashboard.privy.io), then verify the result through Privy's API.

## Rules
- Change only the settings listed below. Don't create a new app, rotate or reveal the app secret, change billing, or touch any other setting.
- Never print, paste or log the app secret or any key. The credentials are in `.env` at the repo root as `APP_ID` and `APP_SECRECT` (spelled this way).
- If a setting needs a paid plan, or credentials only the owner can supply, skip it and report it. Don't enter payment details.

## Settings

1. **Login methods**
   - Turn on **Passkey**, including "allow passkeys for sign-up".
   - Turn on **Google**, using Privy's default OAuth credentials.
   - Turn on **X (Twitter)**, using Privy's default OAuth credentials.
   - Leave **Email** and **External wallet** on.
2. **Embedded wallets**
   - **Ethereum:** create on login for **users without wallets**.
   - Leave Solana off, and leave the wallet mode as it is.
3. **Allowed domains**
   - `http://localhost:5173`, which is Vite.
   - `http://localhost:8787`, which is `wrangler dev`.
   - Leave a note to add the Worker's `https://<name>.workers.dev` domain once it's deployed.
4. **Networks**
   - Add **Ethereum Sepolia** (chain id 11155111).
   - Add **Hedera Testnet** as a custom chain:

     | Field | Value |
     |---|---|
     | Chain id | 296 |
     | Name | Hedera Testnet |
     | Native currency | HBAR, 18 decimals (the JSON-RPC relay uses weibars) |
     | RPC | `https://testnet.hashio.io/api` |
     | Explorer | `https://hashscan.io/testnet` |
5. **Gas sponsorship:** turn it on for Sepolia if it's offered on the current plan. Otherwise skip it and report.
6. **Server wallets and authorization keys:** confirm the wallets API is enabled. **Don't create an authorization key here.** The build creates it later and stores it as a secret.

## Verify

Read the app back from the API and confirm each field. Print only the fields below, never the secret.

```bash
cd /Users/george/Workspace/ethereum-odds-network && set -a && . ./.env && set +a
curl -s -u "$APP_ID:$APP_SECRECT" -H "privy-app-id: $APP_ID" "https://api.privy.io/v1/apps/$APP_ID" | python3 -c "
import json,sys; d=json.load(sys.stdin)
print({k: d.get(k) for k in ['passkey_auth','passkeys_for_signup_enabled','google_oauth','twitter_oauth','email_auth','wallet_auth','allowed_domains']})
print('ethereum create_on_login:', d['embedded_wallet_config']['ethereum']['create_on_login'])"
```

**Expected:**
- `passkey_auth`, `passkeys_for_signup_enabled`, `google_oauth`, `twitter_oauth`, `email_auth` and `wallet_auth` are all `True`.
- `allowed_domains` includes both localhost entries.
- Ethereum `create_on_login` is `users-without-wallets`.

The networks and gas sponsorship may not appear in this response. Confirm those in the dashboard instead.

## Report
Give one line per setting: done, skipped (with the reason), or needs the owner. Include the verify output.
