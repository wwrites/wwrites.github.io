
const fs = require('fs');
const path = require('path');

const SITE_URL = 'https://wwrites.github.io';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

const BATCH_SIZE = 500;
const OUTPUT_DIR = 'articles';
const MANIFEST = '.generated-articles.json';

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
  const pattern = new RegExp(
    `<meta\\s+${attribute}="${escapeRegExp(key)}"\\s+content="[^"]*"\\s*\\/?>`,
    'i'
  );

  const tag = `<meta ${attribute}="${key}" content="${escapeHTML(value)}">`;

  if (pattern.test(html)) {
    return html.replace(pattern, tag);
  }

  return html.replace('</head>', `  ${tag}\n</head>`);
}

// Read SEO information from the beginning of the article body.
// Remove that information from the text displayed to readers.
function extractSEO(body, title) {
  const originalText = String(body || '');
  const lines = originalText.split(/\r?\n/);

  const metadata = {};
  const metadataPattern =
    /^\s*(SEO Title|Meta Description|Suggested URL Slug|Primary Keyword|Related Keywords)\s*:\s*(.*?)\s*$/i;

  let index = 0;

  // Ignore blank lines before the metadata block.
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

    // Allow blank lines inside the metadata block.
    if (foundMetadata && !lines[index].trim()) {
      index++;
      continue;
    }

    // Allow an optional separator after the metadata block.
    if (foundMetadata && /^\s*---+\s*$/.test(lines[index])) {
      index++;
      break;
    }

    break;
  }

  const cleanBody = foundMetadata
    ? lines.slice(index).join('\n').replace(/^\s*\n+/, '')
    : originalText;

  const seoTitle =
    metadata['seo title'] || String(title || 'W.Writes').trim();

  const description =
    metadata['meta description'] ||
    cleanBody
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 155) ||
    String(title || 'W.Writes');

  return {
    seoTitle,
    description,
    cleanBody
  };
}

async function fetchPublishedPosts() {
  const endpoint = new URL('/rest/v1/content', SUPABASE_URL);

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

    if (batch.length < BATCH_SIZE) break;

    offset += BATCH_SIZE;
  }

  return posts;
}

function buildArticleHTML(template, post) {
  const id = String(post.id);
  const title = String(post.title || 'W.Writes');
  const body = String(post.body || '');
  const category = String(post.category || 'W.Writes');

  const language = String(post.language || 'en')
    .toLowerCase()
    .startsWith('ur') ? 'ur' : 'en';

  const isUrdu = language === 'ur';
  const url = `${SITE_URL}/${OUTPUT_DIR}/${id}/`;

  const {
    seoTitle,
    description,
    cleanBody
  } = extractSEO(body, title);

  const pageTitle = `${seoTitle} | W.Writes`;

  const safeTitle = escapeHTML(title);
  const safeBody = escapeHTML(cleanBody);
  const safeCategory = escapeHTML(category);
  const safePageTitle = escapeHTML(pageTitle);

  const date = post.created_at
    ? new Date(post.created_at).toLocaleDateString(
        isUrdu ? 'ur-PK' : 'en-US'
      )
    : '';

  let html = template;

  // Document language and page title.
  html = html.replace(
    /<html\b[^>]*>/i,
    `<html lang="${language}">`
  );

  html = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${safePageTitle}</title>`
  );

  // SEO metadata.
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

  // Canonical URL for this static article.
  const canonicalTag = `<link rel="canonical" href="${url}">`;

  if (/<link\s+rel="canonical"[^>]*>/i.test(html)) {
    html = html.replace(
      /<link\s+rel="canonical"[^>]*>/i,
      canonicalTag
    );
  } else {
    html = html.replace('</head>', `  ${canonicalTag}\n</head>`);
  }

  // Article structured data.
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    description,
    articleBody: cleanBody,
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
    schema.datePublished = post.created_at;
  }

  const schemaScript = JSON.stringify(schema)
    .replace(/</g, '\\u003c');

  html = html.replace(
    '</head>',
    `  <script type="application/ld+json">${schemaScript}</script>\n</head>`
  );

  // Complete static article content.
  const articleHTML = `
    <article class="article" id="article">
      <div class="eyebrow">
        W.WRITES • WORDS THAT TOUCH THE WORLD
      </div>

      <div class="meta">
        <span>${safeCategory}</span>
        <span>${isUrdu ? 'اردو' : 'English'}</span>
        <span>${escapeHTML(date)}</span>
      </div>

      <h1 class="${isUrdu ? 'urdu' : ''}">${safeTitle}</h1>

      <div class="article-body ${isUrdu ? 'urdu' : ''}" id="articleBody">${safeBody}</div>

      <div class="actions">
        <button class="btn" id="copyBtn">Copy Article</button>
        <button class="btn gold" id="shareBtn">Share Article</button>
        <a class="btn" href="/">Back Home</a>
      </div>
    </article>`;

  // Replace the complete main section.
  const mainPattern = /<main\b[^>]*>[\s\S]*?<\/main>/i;

  if (!mainPattern.test(html)) {
    throw new Error(`Main section not found for article ${id}`);
  }

  html = html.replace(
    mainPattern,
    `<main class="wrap">\n${articleHTML}\n</main>`
  );

  // Replace the dynamic Supabase script with static-page controls.
  const modulePattern =
    /<script\b(?=[^>]*\btype=["']module["'])[^>]*>[\s\S]*?<\/script>/i;

  if (!modulePattern.test(html)) {
    throw new Error(`Original module script not found for article ${id}`);
  }

  const pageScript = `
  <script>
    document.getElementById('year').textContent =
      new Date().getFullYear();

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

  // Keep internal links pointing to the homepage.
  html = html.replace(/href="index\.html"/g, 'href="/"');

  // Validate generated article before saving.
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

  if (!html.includes(`href="${url}"`)) {
    throw new Error(`Canonical URL missing for ${id}`);
  }

  // Ensure SEO metadata is not displayed in the article.
  if (/SEO Title:|Meta Description:/i.test(cleanBody)) {
    throw new Error(`SEO metadata was not removed for ${id}`);
  }

  return html;
}

async function main() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Supabase GitHub secrets are missing.');
  }

  const template = fs.readFileSync('post.html', 'utf8');
  const posts = await fetchPublishedPosts();

  const currentIds = [];

  for (const post of posts) {
    const id = String(post.id || '');

    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error(`Invalid article ID: ${id}`);
    }

    if (!post.title) {
      throw new Error(`Article title is missing for ${id}`);
    }

    const folder = path.join(OUTPUT_DIR, id);
    const outputFile = path.join(folder, 'index.html');

    fs.mkdirSync(folder, { recursive: true });

    const html = buildArticleHTML(template, post);

    fs.writeFileSync(outputFile, html, 'utf8');

    currentIds.push(id);

    console.log(`Generated article: ${post.title} (${id})`);
  }

  // Remove only pages previously created by this generator.
  let previousIds = [];

  if (fs.existsSync(MANIFEST)) {
    previousIds = JSON.parse(
      fs.readFileSync(MANIFEST, 'utf8')
    );

    if (!Array.isArray(previousIds)) {
      throw new Error('Invalid generated articles manifest.');
    }
  }

  for (const oldId of previousIds) {
    if (
      /^[0-9a-f-]{36}$/i.test(oldId) &&
      !currentIds.includes(oldId)
    ) {
      fs.rmSync(path.join(OUTPUT_DIR, oldId), {
        recursive: true,
        force: true
      });

      console.log(`Removed unpublished article: ${oldId}`);
    }
  }

  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(currentIds, null, 2) + '\n'
  );

  console.log(
    `SUCCESS: Generated ${currentIds.length} complete static article pages.`
  );
}

main().catch(error => {
  console.error('ARTICLE GENERATION FAILED:', error);
  process.exit(1);
});
