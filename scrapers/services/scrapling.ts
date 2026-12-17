import * as cheerio from 'cheerio';

/**
 * Scrapling (self-hosted) scraper.
 * Calls the scrapling-adapter service, which renders Google Search through the Scrapling MCP
 * stealth browser and returns the results block as HTML in `{ data }`.
 * Adapter URL: SCRAPLING_ADAPTER_URL env var. Adapter key: the "Scraper API Key" field in Settings.
 */
const scrapling:ScraperSettings = {
   id: 'scrapling',
   name: 'Scrapling (self-hosted)',
   website: 'github.com/D4Vinci/Scrapling',
   resultObjectKey: 'data',
   headers: (_keyword, settings) => ({ Authorization: `Bearer ${settings.scaping_api || ''}` }),
   scrapeURL: (keyword, _settings, countryData, pagination) => {
      const base = (process.env.SCRAPLING_ADAPTER_URL || '').replace(/\/+$/, '');
      if (!base) {
         console.log('[ERROR] SCRAPLING_ADAPTER_URL is not set');
         return '';
      }
      const country = keyword.country || 'US';
      const lang = (countryData[country] && countryData[country][2]) || 'en';
      // Arabic-locale countries still get English results unless the keyword itself is Arabic.
      const hl = /[\u0600-\u06FF]/.test(keyword.keyword) ? lang : 'en';
      const p = pagination || { start: 0, num: 10, page: 1 };
      const params = new URLSearchParams({
         q: keyword.keyword,
         gl: country,
         hl,
         start: String(p.start || 0),
         device: keyword.device === 'mobile' ? 'mobile' : 'desktop',
      });
      return `${base}/serp?${params.toString()}`;
   },
   serpExtractor: (content) => {
      const extractedResult: scraperExtractedItem[] = [];
      const $ = cheerio.load(content);
      const seen = new Set<string>();
      let lastPosition = 0;

      const push = (title: string, href: string | undefined) => {
         if (!title || !href) return;
         let url = href;
         // Unwrap /url?q= redirects
         if (url.startsWith('/url?')) {
            const q = new URLSearchParams(url.slice(5)).get('q');
            url = q || '';
         }
         if (!url.startsWith('http') || url.includes('google.com/search') || seen.has(url)) return;
         seen.add(url);
         lastPosition += 1;
         extractedResult.push({ title: title.trim(), url, position: lastPosition });
      };

      // Organic results live in #rso; ads are in #tads/#bottomads and are skipped.
      $('#rso a:has(h3)').each((_, el) => {
         push($(el).find('h3').first().text(), $(el).attr('href'));
      });

      // Newer layouts: headings without h3
      if (extractedResult.length === 0) {
         $('#rso [role="heading"]').each((_, el) => {
            push($(el).text(), $(el).closest('a').attr('href'));
         });
      }

      if (extractedResult.length === 0 && $('#rso').length === 0 && $('#search').length === 0) {
         throw new Error('[ERROR] Scrapling adapter returned no Google results block');
      }
      return extractedResult;
   },
};

export default scrapling;
