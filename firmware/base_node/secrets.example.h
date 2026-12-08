// Copy this file to secrets.h (same folder) and fill it in.
// secrets.h is git-ignored: never commit your Wi-Fi password or device key.

#define WIFI_SSID     "your-wifi-name"
#define WIFI_PASSWORD "your-wifi-password"

// The 43-character key printed by `npm run seed` (or Settings -> Rotate key on the website).
#define DEVICE_KEY    "paste-the-device-key-here"

// Your Netlify site address, without https:// and without a trailing slash.
// Use the Netlify address, NOT the Render one: the API refuses requests that skip Netlify.
#define API_HOST      "ifeed.netlify.app"
