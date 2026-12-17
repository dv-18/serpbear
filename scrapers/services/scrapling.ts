import * as cheerio from 'cheerio';

// Google location names (geotarget canonical names) for the GCC markets. Sent as `uule` so results
// match a searcher in that market rather than the Scrapling server's own location.
const LOCATIONS: Record<string, string> = {
   AE: 'Dubai,Dubai,United Arab Emirates',
   SA: 'Riyadh,Riyadh Province,Saudi Arabia',
   QA: 'Doha,Qatar',
   KW: 'Kuwait',
   BH: 'Bahrain',
   OM: 'Oman',
};
const UULE_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const toUule = (name: string): string => {
   if (!name || name.length >= UULE_KEYS.length) return '';
   return `w+CAIQICI${UULE_KEYS[name.length]}${Buffer.from(name, 'utf8').toString('base64')}`;
};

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
      const uule = toUule(LOCATIONS[country] || '');
      if (uule) params.set('uule', uule);
      return `${base}/serp?${params.toString()}`;
   },
   serpExtractor: (content) => {
      const extractedResult: scraperExtractedItem[] = [];
      const $ = cheerio.load(content);
      const seen = new Set<string>();
      let lastPosition = 0;

      // Google now hides result links behind encoded /goto?url=... redirects. The visible citation
      // ("https://www.cavo.ae › collections › vinyl-records-dubai") still shows the site, so rebuild
      // the URL from it: origin always, path only when every breadcrumb part looks like a real slug.
      const urlFromCite = (cite: string): string => {
         const text = cite.replace(/\s+/g, ' ').trim();
         const m = text.match(/^(https?:\/\/[^\s›]+)(.*)$/);
         if (!m) return '';
         const origin = m[1].replace(/\/+$/, '');
         const parts = m[2].split('›').map((s) => s.trim()).filter(Boolean);
         const slugLike = parts.length > 0
            && parts.every((p) => /^[a-z0-9._~%-]+$/.test(p) && !p.includes('..') && !p.includes('…'));
         return slugLike ? `${origin}/${parts.join('/')}` : `${origin}/`;
      };

      const resolveUrl = (href: string, el: any): string => {
         if (/^https?:\/\//.test(href) && !/^https?:\/\/(www\.)?google\./.test(href)) return href;
         if (href.startsWith('/url?')) {
            const q = new URLSearchParams(href.slice(5)).get('q') || '';
            if (/^https?:\/\//.test(q)) return q;
         }
         return urlFromCite($(el).find('cite').first().text());
      };

      const push = (title: string, href: string | undefined, el: any) => {
         if (!title || !href) return;
         const key = href; // dedupe on the raw link, so two pages of one site both count
         if (seen.has(key)) return;
         seen.add(key);
         lastPosition += 1;
         // A result with no readable site (e.g. a social profile card) still takes its position.
         extractedResult.push({ title: title.trim(), url: resolveUrl(href, el), position: lastPosition });
      };

      // Organic results live in #rso; ads are in #tads/#bottomads and are skipped.
      $('#rso a:has(h3)').each((_, el) => {
         push($(el).find('h3').first().text(), $(el).attr('href'), el);
      });

      // Newer layouts: headings without h3
      if (extractedResult.length === 0) {
         $('#rso [role="heading"]').each((_, el) => {
            const a = $(el).closest('a');
            push($(el).text(), a.attr('href'), a.get(0));
         });
      }

      if (extractedResult.length === 0 && $('#rso').length === 0 && $('#search').length === 0) {
         throw new Error('[ERROR] Scrapling adapter returned no Google results block');
      }
      return extractedResult;
   },
};

export default scrapling;
