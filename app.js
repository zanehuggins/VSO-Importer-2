// app.js — CSV → JSON Converter (VSO Schema)

const fileInput = document.getElementById('csvFile');
const parseBtn = document.getElementById('parseBtn');
const resetBtn = document.getElementById('resetBtn');
const output = document.getElementById('jsonOutput');
const statusEl = document.getElementById('status');
const schemaSelect = document.getElementById('schemaSelect');
const batchSizeInput = document.getElementById('batchSize');
const copyBtn = document.getElementById('copyBtn');
const downloadBtn = document.getElementById('downloadBtn');
const openaiKeyInput = document.getElementById('openaiKey');
const runEnrichmentBtn = document.getElementById('runEnrichmentBtn');
const aiStatusEl = document.getElementById('aiStatus');
const forceOverviewCheckbox = document.getElementById('forceOverview');

let parsedData = [];

/**
 * VSO SCHEMA — mirrors the WordPress VSO Importer exactly
 * Field order is deterministic and intentional
 */
const VSO_SCHEMA = [
  'post_title',
  'organization',
  'address',
  'address_verified',
  'city',
  'state',
  'country',
  'phone',
  'email',
  'website',
  'zip_code',
  'district',
  'service',
  'overview',
  'low_confidence'
];

/**
 * CSV HEADER → VSO FIELD MAP
 * Left side = exact CSV column header
 * Right side = VSO schema field
 */
const CSV_TO_VSO_MAP = {
  'Name': 'post_title',
  'VSO Organization': 'organization',
  'Address': 'address',
  'City': 'city',
  'State': 'state',
  'Phone Number': 'phone',
  'District': 'district'
};

/**
 * UI helpers
 */
const setStatus = (msg, isError = false) => {
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', isError);
};

/**
 * Utility helpers
 */
const chunkArray = (arr, size) => {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
};

const normalizeValue = (val) => {
  if (val === undefined || val === null) return '';
  const trimmed = String(val).trim();
  if (trimmed.toLowerCase() === 'nan') return '';
  return trimmed;
};

const extractZipFromAddress = (address) => {
  if (!address) return '';
  const match = address.match(/\b\d{5}(?:-\d{4})?\b/);
  return match ? match[0] : '';
};

const ADDRESS_PLACEHOLDER_PATTERNS = [
  /\banytown\b/i,
  /\b(?:example|sample|placeholder)\b/i,
  /\bunknown\b/i,
  /\bnot available\b/i,
  /\bn\/a\b/i,
  /\bno address\b/i,
  /\b(?:vso|veterans?\s+service)\s+(?:st|street|ave|avenue|rd|road|dr|drive|blvd|boulevard)\b/i
];

const isUsableAIAddress = (address, confidence) => {
  const normalizedAddress = normalizeValue(address).replace(/\s+/g, ' ');
  if (!normalizedAddress) return false;
  if (confidence !== 'high') return false;

  return !ADDRESS_PLACEHOLDER_PATTERNS.some((pattern) => (
    pattern.test(normalizedAddress)
  ));
};

const WEBSITE_BLOCKED_HOST_PATTERNS = [
  /(?:^|\.)facebook\.com$/i,
  /(?:^|\.)instagram\.com$/i,
  /(?:^|\.)x\.com$/i,
  /(?:^|\.)twitter\.com$/i,
  /(?:^|\.)linkedin\.com$/i,
  /(?:^|\.)youtube\.com$/i,
  /(?:^|\.)youtu\.be$/i,
  /(?:^|\.)tiktok\.com$/i,
  /(?:^|\.)yelp\.com$/i,
  /(?:^|\.)mapquest\.com$/i,
  /(?:^|\.)google\.com$/i
];

const WEBSITE_BLOCKED_PATH_PATTERNS = [
  /\.(?:pdf|docx?|xlsx?|pptx?|jpg|jpeg|png|gif|webp)$/i,
  /\/(?:posts?|blog|news|stories?|story|article|articles|event|events|calendar|category|tag|author)\b/i
];

const WEBSITE_ALLOWED_PATH_PATTERNS = [
  /^\/$/i,
  /^\/(?:contact|contact-us|about|about-us|locations?|find-us|find-a-location)\/?$/i
];

const EMAIL_PLACEHOLDER_PATTERNS = [
  /\b(?:example|sample|placeholder|unknown|test)\b/i,
  /^(?:no-?reply|do-?not-?reply)@/i
];

const FREE_EMAIL_PROVIDERS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com'
]);

const getComparableDomain = (value) => (
  normalizeValue(value)
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
);

const domainsLikelyMatch = (left, right) => {
  const normalizedLeft = getComparableDomain(left);
  const normalizedRight = getComparableDomain(right);

  if (!normalizedLeft || !normalizedRight) return false;

  return (
    normalizedLeft === normalizedRight ||
    normalizedLeft.endsWith(`.${normalizedRight}`) ||
    normalizedRight.endsWith(`.${normalizedLeft}`)
  );
};

const normalizeWebsiteUrl = (website) => {
  let candidate = normalizeValue(website);
  if (!candidate) return '';

  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (err) {
    return '';
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) return '';

  const hostname = getComparableDomain(parsed.hostname);
  if (!hostname || !hostname.includes('.') || hostname === 'localhost') {
    return '';
  }
  if (WEBSITE_BLOCKED_HOST_PATTERNS.some((pattern) => pattern.test(hostname))) {
    return '';
  }

  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  if (WEBSITE_BLOCKED_PATH_PATTERNS.some((pattern) => pattern.test(pathname))) {
    return '';
  }
  if (
    pathname !== '/' &&
    !WEBSITE_ALLOWED_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
  ) {
    return '';
  }

  return `https://${hostname}${pathname === '/' ? '/' : pathname}`;
};

const getUsableAIWebsite = (website, confidence) => {
  if (confidence !== 'high') return '';
  return normalizeWebsiteUrl(website);
};

const getUsableAIEmail = (email, confidence, website) => {
  const normalizedEmail = normalizeValue(email).toLowerCase();
  if (!normalizedEmail) return '';
  if (confidence !== 'high') return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return '';
  if (EMAIL_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(normalizedEmail))) {
    return '';
  }

  const emailDomain = normalizedEmail.split('@')[1];
  if (!emailDomain || FREE_EMAIL_PROVIDERS.has(emailDomain)) {
    return '';
  }

  if (website && !domainsLikelyMatch(emailDomain, website)) {
    return '';
  }

  return normalizedEmail;
};

const buildPostTitle = (name, organization, city) => {
  const normalizedName = normalizeValue(name);
  if (normalizedName) return normalizedName;

  const normalizedOrg = normalizeValue(organization);
  const normalizedCity = normalizeValue(city);

  if (normalizedOrg && normalizedCity) {
    return `${normalizedOrg} - ${normalizedCity}`;
  }
  if (normalizedOrg) return normalizedOrg;
  if (normalizedCity) return normalizedCity;

  return 'Unknown VSO';
};

/**
 * Enforce VSO schema strictly
 * Maps CSV headers → VSO schema fields
 * Missing fields are intentionally left blank
 */
const normalizeVSORow = (row) => {
  // If already normalized, return as-is
  if (row.post_title !== undefined) {
    row.post_title = buildPostTitle(row.post_title, row.organization, row.city);
    return row;
  }

  const obj = {};

  // Initialize all schema fields with defaults
  VSO_SCHEMA.forEach((key) => {
    if (key === 'low_confidence') {
      obj[key] = false;
    } else if (key === 'address_verified') {
      obj[key] = false; // CSV addresses are unverified by default
    } else {
      obj[key] = '';
    }
  });

  // Map CSV columns into schema fields
  Object.entries(CSV_TO_VSO_MAP).forEach(([csvHeader, schemaKey]) => {
    if (row[csvHeader] !== undefined) {
      obj[schemaKey] = normalizeValue(row[csvHeader]);
    }
  });

  obj.post_title = buildPostTitle(obj.post_title, obj.organization, obj.city);

  // Extract ZIP from CSV address if present
  if (obj.address && !obj.zip_code) {
    const zip = extractZipFromAddress(obj.address);
    if (zip) {
      obj.zip_code = zip;
    }
  }

  return obj;
};

/**
 * CSV parse handler
 */
parseBtn.addEventListener('click', () => {
  const file = fileInput.files[0];
  if (!file) {
    setStatus('Please select a CSV file.', true);
    return;
  }

  setStatus('Parsing CSV…');

  Papa.parse(file, {
    header: true,
    skipEmptyLines: true,
    complete: (results) => {
      if (!results.data || !results.data.length) {
        setStatus('No data rows found in CSV.', true);
        return;
      }

      // Always normalize to VSO schema for output
      schemaSelect.value = 'vso'; // Lock schema to VSO
      const batchSize = parseInt(batchSizeInput.value, 10) || 10;
      parsedData = results.data.map(normalizeVSORow);
      // Output flat array (no batch wrapper)
      output.value = JSON.stringify(parsedData, null, 2);
      setStatus(
        `Parsed ${parsedData.length} records into ${Math.ceil(parsedData.length / batchSize)} batch(es).`
      );
    },
    error: (err) => {
      setStatus(`CSV parsing error: ${err.message}`, true);
    }
  });
});

/**
 * Reset UI
 */
resetBtn.addEventListener('click', () => {
  fileInput.value = '';
  output.value = '';
  parsedData = [];
  setStatus('');
});

/**
 * Copy JSON to clipboard
 */
if (copyBtn && output) {
  copyBtn.addEventListener('click', async () => {
    if (!output.value) {
      setStatus('Nothing to copy.', true);
      return;
    }

    try {
      await navigator.clipboard.writeText(output.value);
      const originalText = copyBtn.textContent;
      copyBtn.textContent = 'Copied!';
      setStatus('JSON copied to clipboard.');
      setTimeout(() => {
        copyBtn.textContent = originalText || 'Copy JSON';
      }, 1200);
    } catch (err) {
      console.error('Clipboard copy failed:', err);
      setStatus('Failed to copy JSON.', true);
    }
  });
}

/**
 * Download JSON file
 */
downloadBtn.addEventListener('click', () => {
  if (!output.value) return;

  const blob = new Blob([output.value], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = 'vso-import.json';
  a.click();

  URL.revokeObjectURL(url);
  setStatus('JSON file downloaded.');
});



// Load saved OpenAI API key on startup (local only)
const savedKey = localStorage.getItem('openai_api_key');
if (savedKey && openaiKeyInput) {
  openaiKeyInput.value = savedKey;
}

// Persist API key locally when updated
if (openaiKeyInput) {
  openaiKeyInput.addEventListener('change', () => {
    const key = openaiKeyInput.value.trim();
    if (key.startsWith('sk-')) {
      localStorage.setItem('openai_api_key', key);
    }
  });
}

/**
 * Run AI Enrichment — Single OpenAI Call Per Row
 */
if (runEnrichmentBtn) {
  runEnrichmentBtn.addEventListener('click', async () => {
if (!parsedData.length) {
  aiStatusEl.textContent = 'Parse a CSV before running AI enrichment.';
  aiStatusEl.classList.add('error');
  return;
}
// Ensure data is normalized to VSO schema before enrichment
if (schemaSelect.value !== 'vso') {
  parsedData = parsedData.map(normalizeVSORow);
}

    const apiKey = openaiKeyInput?.value?.trim();
    if (!apiKey) {
      aiStatusEl.textContent = 'OpenAI API key is required.';
      aiStatusEl.classList.add('error');
      return;
    }

    aiStatusEl.classList.remove('error');
    aiStatusEl.textContent = 'Running AI enrichment…';

    let updated = 0;

    for (const row of parsedData) {
      const skipReasons = [];
      let didUpdate = false;

      // Skip rows already fully enriched
      if (
        row.address_verified &&
        row.website &&
        row.overview &&
        row.email
      ) {
        continue;
      }

      if (!row.post_title || !row.state) {
        row.low_confidence = true;
        skipReasons.push('missing post_title or state');
        console.warn('Skipping row:', row.post_title, skipReasons);
        continue;
      }

      try {
        const prompt = `
You are enriching structured directory data for a Veterans Service Organization.

Organization:
Name: ${row.post_title}
Organization Type: ${row.organization || ''}
State: ${row.state}

Instructions:
- Prefer accuracy over completeness
- Do NOT invent specific facts
- You may provide general descriptions for overviews if exact details are unavailable
- Do NOT overwrite existing values
- Only return an address when you can verify an exact real-world street address from a public source
- If you cannot verify a real address, return "" for address
- Never create placeholder or example addresses like 123 Main St, 123 VSO St, or Anytown
- Address must be Google Maps formatted: Street, City, ST ZIP
- Website must be the official homepage or contact page on the organization's own domain
- Do NOT return article URLs, post pages, event pages, PDFs, directory pages, search results, or social profiles as website
- Do NOT guess, infer, or fabricate a website from the organization name, acronym, city, or domain patterns
- Do NOT assume a domain exists just because it looks plausible
- Email must be a public, official contact email listed on the official website or an official public directory
- Do NOT guess, infer, or fabricate an email address from a person's name, organization name, or common mailbox patterns
- If website or email cannot be clearly verified, return "" for that field
- Overview must be a short, factual paragraph

If uncertain about any field, return it as an empty string.

Return JSON only in this exact shape:
{
  "address": "",
  "address_confidence": "high | low",
  "website": "",
  "website_confidence": "high | low",
  "email": "",
  "email_confidence": "high | low",
  "overview": "",
  "overall_confidence": "high | low"
}
        `.trim();

        const response = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0
          })
        });

        const result = await response.json();
        const content = result?.choices?.[0]?.message?.content;

        if (!content) {
          row.low_confidence = true;
          skipReasons.push('empty AI response');
          console.warn('Skipping row:', row.post_title, skipReasons);
          continue;
        }

        let enriched;
        try {
          const cleaned = content
            .replace(/```json/gi, '')
            .replace(/```/g, '')
            .trim();
          enriched = JSON.parse(cleaned);
        } catch (err) {
          row.low_confidence = true;
          skipReasons.push('invalid JSON from AI');
          console.warn('Skipping row:', row.post_title, skipReasons);
          continue;
        }

        // Address (AI-provided only when missing and clearly trustworthy)
        if (!row.address && enriched.address) {
          if (isUsableAIAddress(enriched.address, enriched.address_confidence)) {
            row.address = normalizeValue(enriched.address);
            row.address_verified = true;

            if (!row.zip_code) {
              const zip = extractZipFromAddress(row.address);
              if (zip) {
                row.zip_code = zip;
              }
            }

            didUpdate = true;
          } else {
            row.low_confidence = true;
            console.warn(
              'Rejected AI address that looked unverified or placeholder:',
              row.post_title,
              enriched.address
            );
          }
        }

        // Website (only if blank and clearly official)
        if (!row.website && enriched.website) {
          const usableWebsite = getUsableAIWebsite(
            enriched.website,
            enriched.website_confidence
          );

          if (usableWebsite) {
            row.website = usableWebsite;
            didUpdate = true;
          } else {
            row.low_confidence = true;
            console.warn(
              'Rejected AI website that looked non-official or unverifiable:',
              row.post_title,
              enriched.website
            );
          }
        }

        // Email (only if blank and clearly official)
        if (!row.email && enriched.email) {
          const usableEmail = getUsableAIEmail(
            enriched.email,
            enriched.email_confidence,
            row.website
          );

          if (usableEmail) {
            row.email = usableEmail;
            didUpdate = true;
          } else {
            row.low_confidence = true;
            console.warn(
              'Rejected AI email that looked non-official or unverifiable:',
              row.post_title,
              enriched.email
            );
          }
        }

        // Overview (forceable)
        if (!row.overview && enriched.overview) {
          if (
            enriched.overall_confidence === 'high' ||
            forceOverviewCheckbox?.checked
          ) {
            row.overview = enriched.overview;
            didUpdate = true;
          }
        }

        if (enriched.overall_confidence !== 'high') {
          row.low_confidence = true;
        }

        // Only increment updated if at least one field changed
        if (!didUpdate) {
          row.low_confidence = true;
          console.warn(
            'AI returned no usable enrichment for:',
            row.post_title
          );
          continue;
        }
        updated++;
      } catch (err) {
        console.error('AI enrichment error:', err);
        row.low_confidence = true;
      }
    }

    // Re-render output — FORCE VSO SCHEMA NORMALIZATION
    const batchSize = parseInt(batchSizeInput.value, 10) || 10;
    // Output flat array (no batch wrapper)
    output.value = JSON.stringify(parsedData, null, 2);

    aiStatusEl.textContent =
      `AI enrichment complete. ${updated} row(s) processed. ` +
      `See console for skipped-row details.`;
  });
}
