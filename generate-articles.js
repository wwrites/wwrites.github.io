
const fs = require('fs');
const path = require('path');

const SITE_URL = 'https://wwrites.github.io';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

const BATCH_SIZE = 500;
const OUTPUT_DIR = 'articles';
const MANIFEST = '.generated-articles.json';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SEO_FIELDS = [
  'SEO Title',
  'Meta Description',
  'Suggested URL Slug',
  'Primary Keyword',
  'Related Keywords'
];

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function setMeta(html, attribute, key, value) {
  const escapedKey = escapeRegExp(key);

  const pattern = new RegExp(
    `<meta\\b(?=[^>]*\\b${attribute}="${escapedKey}")[^>]*>`,
    'i'
  );

  const tag =
    `<meta ${attribute}="${key}" content="${escapeHTML(value)}">`;

  if (pattern.test(html)) {
    return html.replace(pattern, tag);
  }

  return html.replace('</head>', `  ${tag}\n</head>`);
}

// Extract SEO metadata from the beginning of the article.
// Metadata is never displayed in the reader-facing article body.
function extractSEO(body, title) {
  const originalText = String(body || '');
  const lines = originalText.split(/\r?\n/);

  const metadata = {};

  const metadataPattern =
    /^\s*(SEO Title|Meta Description|Suggested URL Slug|Primary Keyword|Related Keywords)\s*:\s*(.*?)\s*$/i;

  let index = 0;

  while (index < lines.length && !lines[index].trim()) {
    index++;
  }

  let foundMetadata = false;

  while (index < lines.length) {
    const match = lines[index].match(metadataPattern);

    if (match) {
      foundMetadata = true;
      metadata[match[1].toLowerCase()] = match[2].trim();
      index++;
      continue;
    }

    if (foundMetadata && !lines[index].trim()) {
      index++;
      continue;
    }

    if (foundMetadata && /^\s*---+\s*$/.test(lines[index])) {
      index++;
      break;
    }

    break;
  }

  const cleanBody = (
    foundMetadata
      ? lines.slice(index).join('\n')
      : originalText
  ).replace(/^\s*\n+/, '').trim();

  const seoTitle =
    metadata['seo title'] ||
    String(title || 'W.Writes').trim();

  const description = (
    metadata['meta description'] ||
    cleanBody.replace(/\s+/g, ' ').trim() ||
    String(title || 'W.Writes')
  ).slice(0, 160);

  return {
    seoTitle,
    description,
    cleanBody
  };
}

function validateUUID(id, label = 'Article ID') {
  if (!UUID_PATTERN.test(String(id || ''))) {
    throw new Error(`Invalid ${label}: ${id}`);
  }
}

function readManifest() {
  if (!fs.existsSync(MANIFEST)) {
    return [];
  }

  let ids;

  try {
    ids = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  } catch {
    throw new Error('The generated articles manifest contains invalid JSON.');
  }

  if (!Array.isArray(ids)) {
    throw new Error('Invalid generated articles manifest: expected an array.');
  }

  const normalizedIds = ids.map(id => {
    validateUUID(id, 'ID in manifest');
    return String(id).toLowerCase();
  });

  if (new Set(normalizedIds).size !== normalizedIds.length) {
    throw new Error('Duplicate article IDs found in the manifest.');
  }

  return normalizedIds;
}

async function fetchPublishedPosts() {
  let endpoint;

  try {
    endpoint = new URL('/rest/v1/content', SUPABASE_URL);
  } catch {
    throw new Error('SUPABASE_URL is missing or invalid.');
  }

  endpoint.searchParams.set(
    'select',
    'id,category,language,title,body,status,created_at'
  );

  endpoint.searchParams.set('status', 'eq.published');
  endpoint.searchParams.set('order', 'created_at.desc');

  const posts = [];
  let offset = 0;

  while (true) {
    const response = await fetch(endpoint, {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        Accept: 'application/json',
        Range: `${offset}-${offset + BATCH_SIZE - 1}`
      }
    });

    if (!response.ok) {
      throw new Error(
        `Supabase error ${response.status}: ${await response.text()}`
      );
    }

    const batch = await response.json();

    if (!Array.isArray(batch)) {
      throw new Error('Unexpected Supabase response.');
    }

    posts.push(...batch);

    console.log(`Fetched ${posts.length} published articles...`);

    if (batch.length < BATCH_SIZE) {
      break;
    }

    offset += BATCH_SIZE;
  }

  return posts;
}

function buildArticleHTML(template, post) {
  const id = String(post.id).toLowerCase();

  validateUUID(id);

  const title = String(post.title || '').trim();
  const body = String(post.body || '');
  const category = String(post.category || 'W.Writes');

  if (!title) {
    throw new Error(`Article title is missing for ${id}`);
  }

  if (!body.trim()) {
    throw new Error(`Article body is empty for ${id}`);
  }

  if (post.status !== 'published') {
    throw new Error(`Article is not published: ${id}`);
  }

  const language = String(post.language || 'en')
    .toLowerCase()
    .startsWith('ur') ? 'ur' : 'en';

  const isUrdu = language === 'ur';
  const direction = isUrdu ? 'rtl' : 'ltr';

  const url = `${SITE_URL}/${OUTPUT_DIR}/${id}/`;

  const {
    seoTitle,
    description,
    cleanBody
  } = extractSEO(body, title);

  if (!cleanBody) {
    throw new Error(`Reader-facing article body is empty for ${id}`);
  }

  const pageTitle = `${seoTitle} | W.Writes`;

  const safeTitle = escapeHTML(title);
  // Keep article HTML as inert JSON until DOMPurify sanitizes it in the browser.
  // This preserves legitimate formatting and images without trusting raw HTML.
  const articleSourceJSON = JSON.stringify(cleanBody).replace(/</g, '\\u003c');
  const safeCategory = escapeHTML(category);
  const safePageTitle = escapeHTML(pageTitle);

  let date = '';

  if (post.created_at) {
    const parsedDate = new Date(post.created_at);

    if (!Number.isNaN(parsedDate.getTime())) {
      date = parsedDate.toLocaleDateString(
        isUrdu ? 'ur-PK' : 'en-US'
      );
    }
  }

  let html = template;

  // Set document language and direction while preserving other attributes.
  html = html.replace(/<html\b[^>]*>/i, originalTag => {
    let updatedTag = originalTag
      .replace(/\s+lang=(["']).*?\1/i, '')
      .replace(/\s+dir=(["']).*?\1/i, '');

    updatedTag = updatedTag.replace(
      />$/,
      ` lang="${language}" dir="${direction}">`
    );

    return updatedTag;
  });

  html = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${safePageTitle}</title>`
  );

  // Search and social sharing metadata.
  html = setMeta(html, 'name', 'description', description);
  html = setMeta(html, 'property', 'og:type', 'article');
  html = setMeta(html, 'property', 'og:site_name', 'W.Writes');
  html = setMeta(html, 'property', 'og:title', pageTitle);
  html = setMeta(html, 'property', 'og:description', description);
  html = setMeta(html, 'property', 'og:url', url);

  html = setMeta(html, 'name', 'twitter:card', 'summary');
  html = setMeta(html, 'name', 'twitter:title', pageTitle);
  html = setMeta(html, 'name', 'twitter:description', description);
  html = setMeta(html, 'name', 'twitter:url', url);

  // Remove existing canonical tags and insert exactly one canonical URL.
  html = html.replace(
    /<link\b(?=[^>]*\brel=["']canonical["'])[^>]*>\s*/gi,
    ''
  );

  const canonicalTag =
    `<link rel="canonical" href="${url}">`;

  html = html.replace(
    '</head>',
    `  ${canonicalTag}\n</head>`
  );

  // Article structured data.
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    description,
    articleBody: cleanBody,
    inLanguage: language,
    articleSection: category,
    mainEntityOfPage: url,
    author: {
      '@type': 'Organization',
      name: 'W.Writes'
    },
    publisher: {
      '@type': 'Organization',
      name: 'W.Writes',
      url: `${SITE_URL}/`
    }
  };

  if (post.created_at) {
    const parsedDate = new Date(post.created_at);

    if (!Number.isNaN(parsedDate.getTime())) {
      schema.datePublished = parsedDate.toISOString();
    }
  }

  // Prevent article text from breaking the JSON-LD script element.
  const schemaScript = JSON.stringify(schema)
    .replace(/</g, '\\u003c');

  // Remove any old Article JSON-LD block before inserting the new one.
  html = html.replace(
    /<script\b(?=[^>]*type=["']application\/ld\+json["'])[^>]*>[\s\S]*?<\/script>\s*/gi,
    ''
  );

  html = html.replace(
    '</head>',
    `  <script type="application/ld+json">${schemaScript}</script>\n</head>`
  );

  // Reader-facing static article content.
  const articleHTML = `
    <article class="article" id="article" dir="${direction}">
      <div class="eyebrow">
        W.WRITES • WORDS THAT TOUCH THE WORLD
      </div>

      <div class="meta">
        <span>${safeCategory}</span>
        <span>${isUrdu ? 'اردو' : 'English'}</span>
        <span>${escapeHTML(date)}</span>
      </div>

      <h1 class="${isUrdu ? 'urdu' : ''}">${safeTitle}</h1>

      <div class="article-body ${isUrdu ? 'urdu' : ''}" id="articleBody"></div>
      <script type="application/json" id="articleSource">${articleSourceJSON}</script>

      <div class="actions">
        <button class="btn" id="copyBtn">Copy Article</button>
        <button class="btn gold" id="shareBtn">Share Article</button>
        <a class="btn" href="/">Back Home</a>
      </div>
    </article>`;

  const mainPattern = /<main\b[^>]*>[\s\S]*?<\/main>/i;

  if (!mainPattern.test(html)) {
    throw new Error(`Main section not found for article ${id}`);
  }

  html = html.replace(
    mainPattern,
    `<main class="wrap">\n${articleHTML}\n</main>`
  );

  // Replace the original dynamic Supabase module with static-page controls.
  const modulePattern =
    /<script\b(?=[^>]*\btype=["']module["'])[^>]*>[\s\S]*?<\/script>/i;

  if (!modulePattern.test(html)) {
    throw new Error(`Original module script not found for article ${id}`);
  }

  const pageScript = `
  <script src="https://cdn.jsdelivr.net/npm/dompurify@3.2.6/dist/purify.min.js"></script>
  <script>
    const yearElement = document.getElementById('year');

    // Sanitize editor-authored HTML before rendering it. Images and safe
    // formatting tags remain available; scripts and unsafe attributes are removed.
    const articleBodyElement = document.getElementById('articleBody');
    const articleSourceElement = document.getElementById('articleSource');
    if (articleBodyElement && articleSourceElement && window.DOMPurify) {
      const articleSource = JSON.parse(articleSourceElement.textContent || '""');
      articleBodyElement.innerHTML = DOMPurify.sanitize(articleSource, {
        USE_PROFILES: { html: true }
      });
    } else if (articleBodyElement) {
      articleBodyElement.textContent = 'Article content could not be safely loaded. Please refresh the page.';
    }

    if (yearElement) {
      yearElement.textContent = new Date().getFullYear();
    }

    const copyButton = document.getElementById('copyBtn');
    const shareButton = document.getElementById('shareBtn');

    copyButton.addEventListener('click', async () => {
      const title = document.querySelector('h1').textContent;
      const body = document.getElementById('articleBody').textContent;

      try {
        await navigator.clipboard.writeText(
          title + '\\n\\n' + body + '\\n\\nW.Writes'
        );

        alert('Article copied successfully.');
      } catch {
        alert('Copy is not available in this browser.');
      }
    });

    shareButton.addEventListener('click', async () => {
      const title = document.querySelector('h1').textContent;
      const body = document.getElementById('articleBody').textContent;

      if (navigator.share) {
        try {
          await navigator.share({
            title,
            text: title + '\\n\\n' + body,
            url: location.href
          });
        } catch {}
      } else {
        try {
          await navigator.clipboard.writeText(
            title + '\\n' + location.href
          );

          alert('Article link copied.');
        } catch {
          alert('Sharing is not available.');
        }
      }
    });
  </script>`;

  html = html.replace(modulePattern, pageScript);

  html = html.replace(/href="index\.html"/g, 'href="/"');

  // Final validation before the page is saved.
  if (!html.includes('id="articleBody"')) {
    throw new Error(`Article body missing for ${id}`);
  }

  if (!html.includes(safeTitle)) {
    throw new Error(`Article title missing for ${id}`);
  }

  if (html.includes('Loading W.Writes article...')) {
    throw new Error(`Old loading content remains for ${id}`);
  }

  if (html.includes('createClient')) {
    throw new Error(`Old Supabase script remains for ${id}`);
  }

  const canonicalCount = (
    html.match(/<link\b(?=[^>]*\brel=["']canonical["'])[^>]*>/gi) || []
  ).length;

  if (canonicalCount !== 1 || !html.includes(`href="${url}"`)) {
    throw new Error(`Canonical URL validation failed for ${id}`);
  }

  if (
    new RegExp(
      `(?:^|\\n)\\s*(${SEO_FIELDS.map(escapeRegExp).join('|')})\\s*:`,
      'i'
    ).test(cleanBody)
  ) {
    throw new Error(`SEO metadata remains in the article body for ${id}`);
  }

  return html;
}

async function main() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Supabase GitHub secrets are missing.');
  }

  // Validate the existing manifest before changing any generated pages.
  const previousIds = readManifest();

  const template = fs.readFileSync('post.html', 'utf8');

  if (!template.includes('</head>') || !/<main\b/i.test(template)) {
    throw new Error('The post.html template is incomplete or invalid.');
  }

  const posts = await fetchPublishedPosts();

  // Never delete existing pages because of an empty or unexpected response.
  if (posts.length === 0) {
    throw new Error(
      'No published articles were returned. Existing generated pages and manifest have been preserved.'
    );
  }

  const currentIds = [];
  const seenIds = new Set();

  // Validate all records before writing any page.
  for (const post of posts) {
    const id = String(post.id || '').toLowerCase();

    validateUUID(id);

    if (seenIds.has(id)) {
      throw new Error(`Duplicate published article ID: ${id}`);
    }

    seenIds.add(id);

    if (post.status !== 'published') {
      throw new Error(`Unexpected article status for ${id}`);
    }

    if (!String(post.title || '').trim()) {
      throw new Error(`Article title is missing for ${id}`);
    }

    if (!String(post.body || '').trim()) {
      throw new Error(`Article body is empty for ${id}`);
    }

    currentIds.push(id);
  }

  // Build and validate every page before writing any output.
  const generatedPages = [];

  for (const post of posts) {
    const id = String(post.id).toLowerCase();

    const html = buildArticleHTML(template, post);

    generatedPages.push({
      id,
      html,
      title: String(post.title)
    });
  }

  // Write validated pages using temporary files, then rename them.
  for (const page of generatedPages) {
    const folder = path.join(OUTPUT_DIR, page.id);
    const outputFile = path.join(folder, 'index.html');
    const temporaryFile = `${outputFile}.tmp`;

    fs.mkdirSync(folder, { recursive: true });

    fs.writeFileSync(temporaryFile, page.html, 'utf8');
    fs.renameSync(temporaryFile, outputFile);

    console.log(
      `Generated article: ${page.title} (${page.id})`
    );
  }

  // Remove only old pages recorded in the previously validated manifest.
  for (const oldId of previousIds) {
    if (!seenIds.has(oldId)) {
      const oldFolder = path.join(OUTPUT_DIR, oldId);

      fs.rmSync(oldFolder, {
        recursive: true,
        force: true
      });

      console.log(`Removed unpublished article: ${oldId}`);
    }
  }

  // Update the manifest only after successful generation and cleanup.
  const temporaryManifest = `${MANIFEST}.tmp`;

  fs.writeFileSync(
    temporaryManifest,
    JSON.stringify(currentIds, null, 2) + '\n',
    'utf8'
  );

  fs.renameSync(temporaryManifest, MANIFEST);

  console.log(
    `SUCCESS: Generated ${currentIds.length} complete static article pages.`
  );
}

main().catch(error => {
  console.error('ARTICLE GENERATION FAILED:', error);
  process.exit(1);
});
