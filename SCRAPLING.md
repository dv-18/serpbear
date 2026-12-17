# Scrapling scraper (fork addition)

This fork adds a **Scrapling (self-hosted)** scraper to SerpBear. It uses the self-hosted Scrapling MCP server
(stealth browser) to render Google Search, so no paid SERP API is needed.

```
SerpBear  --GET /serp-->  scrapling-adapter  --MCP browser_fetch_once-->  Scrapling MCP (Render)  -->  google.com
```

## Pieces

- `scrapers/services/scrapling.ts`: the SerpBear scraper (registered in `scrapers/index.ts`).
- `scrapling-adapter/`: a small Node service that turns `/serp?q=&gl=&hl=&start=&device=` into a Scrapling
  `browser_fetch_once` call and returns `{ data: "<#search html>" }`. It runs one fetch at a time with a gap.

## Configuration

SerpBear service:
- `SCRAPLING_ADAPTER_URL`: base URL of the adapter, e.g. `http://scrapling-adapter.railway.internal:8080`
- In the app: Settings > Scraper > **Scrapling (self-hosted)**, and put the adapter key in the API key field.

scrapling-adapter service:
- `ADAPTER_KEY`: shared key, must match the key entered in SerpBear settings
- `SCRAPLING_MCP_URL`: default `https://scrapling-mcp-wdzg.onrender.com/mcp`
- `SCRAPLING_MCP_TOKEN`: the Scrapling MCP bearer token
- Optional: `MIN_GAP_MS` (default 3000), `FETCH_TIMEOUT_MS` (default 45000)

## Notes

- Google shows 10 results per page; deeper positions cost one browser load per page. Use the Smart or Custom
  scrape strategy with a low page limit.
- A Google block (CAPTCHA) is returned as HTTP 429 by the adapter and shows as a scrape error in SerpBear.
