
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
    `<meta\\s+${attribute}="${escapeRegExp(key)}"\\s+content="[^"]*"\\s*\\/?>`
  );

  const tag = `<meta ${attribute}="${key}" content="${escapeHTML(value)}">`;

  if (pattern.test(html)) {
    return html.replace(pattern, tag);
  }

  return html.replace('</head>', `  ${tag}\n</head>`);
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
  const description = body.replace(/\s+/g, ' ').trim().slice(0, 155) || title;

  const safeTitle = escapeHTML(title);
  const safeBody = escapeHTML(body);
  const safeCategory = escapeHTML(category);
  const safeDescription = escapeHTML(description);

  const date = post.created_at
    ? new Date(post.created_at).toLocaleDateString(
        isUrdu ? 'ur-PK' : 'en-US'
      )
    : '';

  let html = template;

  html = html.replace(
    /<html lang="[^"]*">/,
    `<html lang="${language}">`
  );

  html = html.replace(
    /<title>[\s\S]*?<\/title>/,
    `<title>${safeTitle} | W.Writes</title>`
  );

  html = setMeta(html, 'name', 'description', description);
  html = setMeta(html, 'property', 'og:type', 'article');
  html = setMeta(html, 'property', 'og:site_name', 'W.Writes');
  html = setMeta(html, 'property', 'og:title', `${title} | W.Writes`);
  html = setMeta(html, 'property', 'og:description', description);
  html = setMeta(html, 'property', 'og:url', url);

  html = setMeta(html, 'name', 'twitter:card', 'summary');
  html = setMeta(html, 'name', 'twitter:title', `${title} | W.Writes`);
  html = setMeta(html, 'name', 'twitter:description', description);
  html = setMeta(html, 'name', 'twitter:url', url);

  html = html.replace(
    '</head>',
    `  <link rel="canonical" href="${url}">\n</head>`
  );

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    description,
    articleBody: body,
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

  html = html.replace(
    /<main class="wrap">[\s\S]*?<\/main>/,
    `<main class="wrap">\n${articleHTML}\n</main>`
  );

  html = html.replace(/href="index\.html"/g, 'href="/"');

  const pageScript = `
<script>
  const copyButton = document.getElementById('copyBtn');
  const shareButton = document.getElementById('shareBtn');

  copyButton.addEventListener('click', async () => {
    const title = document.querySelector('h1').textContent;
    const body = document.getElementById('articleBody').textContent;

    try {
      await navigator.clipboard.writeText(
        title + '\\\\n\\\\n' + body + '\\\\n\\\\nW.Writes'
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
          text: title + '\\\\n\\\\n' + body,
          url: location.href
        });
      } catch {}
    } else {
      try {
        await navigator.clipboard.writeText(title + '\\\\n' + location.href);
        alert('Article link copied.');
      } catch {
        alert('Sharing is not available.');
      }
    }
  });
</script>`;

  html = html.replace(
    /<script type="module">[\s\S]*?<\/script>/,
    pageScript
  );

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

    const folder = path.join(OUTPUT_DIR, id);
    const outputFile = path.join(folder, 'index.html');

    fs.mkdirSync(folder, { recursive: true });

    const html = buildArticleHTML(template, post);
    fs.writeFileSync(outputFile, html, 'utf8');

    currentIds.push(id);
  }

  // Remove only article pages created by this generator
  // that are no longer published.
  let previousIds = [];

  if (fs.existsSync(MANIFEST)) {
    previousIds = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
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
    `Success: generated ${currentIds.length} static article pages.`
  );
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});

