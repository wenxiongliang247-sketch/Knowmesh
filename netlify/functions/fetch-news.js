// 定时自动抓取 15 个中英文 AI / 科技 RSS & Atom 源 → 并发调智谱免费 API 提炼成知脉卡片 JSON → 存入 Netlify Blobs
// 调度周期见 netlify.toml: schedule = "0 * * * *"（每 1 小时执行一次，每次最多并发提炼 7 篇，日更最高约 168 篇）
const { getStore } = require('@netlify/blobs');

const ZHIPU_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const BATCH_SIZE = 7;       // 每次定时任务并发提炼的文章数（24次/天 × 7篇 ≈ 168篇/天）
const MAX_STORED = 300;     // 公共文章库最多保留最新 300 篇
const FETCH_TIMEOUT = 5000; // 单个 RSS 源超时时间
const AI_TIMEOUT = 12000;   // 单次智谱 API 摘要超时时间

// 泛科技源使用关键词过滤，确保只入库 AI / 智能体 / 效率工具相关内容
const AI_KEYWORD_RE = /AI|人工智能|大模型|语言模型|LLM|Agent|智能体|RAG|GPT|ChatGPT|Claude|Gemini|DeepSeek|Qwen|通义|智谱|OpenAI|Anthropic|生成式|多模态|提示词|Prompt|MCP|机器人|机器学习|神经网络|开源模型|Copilot|Cursor|工作流|算力|推理|微调|向量/i;

// 15 个已实测连通的公开、稳定 RSS / Atom 源（中英文均衡覆盖）
const RSS_FEEDS = [
  // 中文源（6）
  { name: '量子位', url: 'https://www.qbitai.com/feed', topicId: 't_trend', domainId: 'dom_trend', filterAi: false },
  { name: '少数派', url: 'https://sspai.com/feed', topicId: 't_workflow', domainId: 'dom_work', filterAi: true },
  { name: '爱范儿', url: 'https://www.ifanr.com/feed', topicId: 't_trend', domainId: 'dom_trend', filterAi: true },
  { name: 'IT之家', url: 'https://www.ithome.com/rss/', topicId: 't_trend', domainId: 'dom_trend', filterAi: true },
  { name: 'TechWeb', url: 'https://www.techweb.com.cn/rss/allnews.xml', topicId: 't_trend', domainId: 'dom_trend', filterAi: true },
  { name: '阮一峰网络日志', url: 'https://www.ruanyifeng.com/blog/atom.xml', topicId: 't_workflow', domainId: 'dom_work', filterAi: true },
  // 英文源（9）
  { name: 'OpenAI Blog', url: 'https://openai.com/news/rss.xml', topicId: 't_trend', domainId: 'dom_trend', filterAi: false },
  { name: 'Google AI', url: 'https://blog.google/technology/ai/rss/', topicId: 't_trend', domainId: 'dom_trend', filterAi: false },
  { name: 'Hugging Face', url: 'https://huggingface.co/blog/feed.xml', topicId: 't_agent', domainId: 'dom_build', filterAi: false },
  { name: 'The Verge AI', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', topicId: 't_trend', domainId: 'dom_trend', filterAi: false },
  { name: 'TechCrunch AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/', topicId: 't_trend', domainId: 'dom_trend', filterAi: false },
  { name: 'MIT Tech Review', url: 'https://www.technologyreview.com/feed/', topicId: 't_trend', domainId: 'dom_trend', filterAi: true },
  { name: 'The Decoder', url: 'https://the-decoder.com/feed/', topicId: 't_trend', domainId: 'dom_trend', filterAi: false },
  { name: 'MarkTechPost', url: 'https://www.marktechpost.com/feed/', topicId: 't_agent', domainId: 'dom_build', filterAi: false },
  { name: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/', topicId: 't_agent', domainId: 'dom_build', filterAi: true }
];

function stripHtml(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLink(block) {
  // Atom 格式: <link rel="alternate" href="https://..." /> 或 <link href="..." />
  const atomHref = block.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i);
  if (atomHref && atomHref[1]) return stripHtml(atomHref[1]);
  // RSS 格式: <link>https://...</link>
  const rssLink = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
  return rssLink ? stripHtml(rssLink[1]) : '';
}

function parseFeedItems(xml, feed) {
  const items = [];
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  for (const blk of blocks.slice(0, 10)) {
    const title = stripHtml((blk.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
    const link = extractLink(blk);
    const rawDesc =
      (blk.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] ||
      (blk.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || [])[1] ||
      (blk.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1] ||
      '';
    const desc = stripHtml(rawDesc).slice(0, 1200);
    const pubDate = stripHtml(
      (blk.match(/<(pubDate|published|updated)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2]
    );
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;
    if (feed.filterAi && !AI_KEYWORD_RE.test(title + ' ' + desc)) continue;
    items.push({ title, link, desc, pubDate, feed });
  }
  return items;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function summarizeWithZhipu(item) {
  const apiKey = process.env.ZHIPU_API_KEY;
  if (!apiKey) return null;
  const model = process.env.ZHIPU_MODEL || 'glm-4-flash';

  try {
    const resp = await fetchWithTimeout(
      ZHIPU_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          messages: [
            {
              role: 'system',
              content:
                '你是「知脉」AI 科普编辑。请把英文或中文 AI 资讯提炼成中文大白话卡片，只输出纯 JSON（不要 markdown 代码块），字段：' +
                'title(简洁中文标题<=22字), planetLabel(<=8字短标签), plainOneLine(一句话大白话速览<=42字), ' +
                'plainPoints(3条中文要点字符串数组), difficulty("beginner"|"work"|"pro"), ' +
                'quizQuestion(1个10秒理解小测题干), quizOptions(3条 {key:"A"|"B"|"C", text, correct:boolean})。'
            },
            {
              role: 'user',
              content: `来源：${item.feed.name}\n原标题：${item.title}\n摘要：${item.desc}`
            }
          ]
        })
      },
      AI_TIMEOUT
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const raw = (data.choices?.[0]?.message?.content || '')
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/i, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function buildArticleRecord(item, ai) {
  const id = 'auto_' + Buffer.from(item.link).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(-10);
  const today = new Date().toISOString().slice(0, 10);
  const isAgent = item.feed.topicId === 't_agent';
  const isWork = item.feed.topicId === 't_workflow';
  return {
    id,
    kind: 'article',
    topicId: item.feed.topicId,
    domainId: item.feed.domainId,
    mainConceptId: isAgent ? 'c_agent' : isWork ? 'c_workflow' : 'c_genui',
    concepts: [isAgent ? 'c_agent' : isWork ? 'c_workflow' : 'c_rag'],
    difficulty: ai?.difficulty || 'beginner',
    readMins: 2,
    planetLabel: ai?.planetLabel || item.title.slice(0, 8),
    title: ai?.title || item.title,
    hook: ai?.plainOneLine || item.desc.slice(0, 60),
    plainOneLine: ai?.plainOneLine || item.desc.slice(0, 60),
    plainPoints:
      Array.isArray(ai?.plainPoints) && ai.plainPoints.length
        ? ai.plainPoints
        : [item.desc.slice(0, 80) || '点击下方原文链接查看完整内容。'],
    rawBody: item.desc || item.title,
    sourceName: item.feed.name,
    author: item.feed.name,
    publishedAt: item.pubDate ? item.pubDate.slice(0, 16) : today,
    sourceUrl: item.link,
    verificationStatus: '自动抓取·待人工复核',
    quickQuiz:
      ai?.quizQuestion && Array.isArray(ai?.quizOptions)
        ? { question: ai.quizQuestion, options: ai.quizOptions }
        : {
            question: `这篇来自「${item.feed.name}」的资讯核心想说明什么？`,
            options: [
              { key: 'A', text: (ai?.plainOneLine || item.title).slice(0, 26), correct: true },
              { key: 'B', text: '与 AI 或效率工具无关的纯娱乐新闻', correct: false },
              { key: 'C', text: '完全无法查证来源的传闻', correct: false }
            ]
          }
  };
}

exports.handler = async () => {
  const store = getStore('knowmesh-articles');
  const existing = (await store.get('articles', { type: 'json' })) || [];
  const existingUrls = new Set(existing.map((a) => a.sourceUrl));

  // 1. 并发拉取全部 15 个 RSS / Atom 源
  const feedResults = await Promise.allSettled(
    RSS_FEEDS.map(async (feed) => {
      const resp = await fetchWithTimeout(
        feed.url,
        { headers: { 'User-Agent': 'KnowMeshBot/1.0' } },
        FETCH_TIMEOUT
      );
      if (!resp.ok) return [];
      const xml = await resp.text();
      return parseFeedItems(xml, feed).filter((it) => !existingUrls.has(it.link));
    })
  );

  // 2. 按源轮询（round-robin）挑选新文章，避免单个高频源占满
  const buckets = feedResults
    .filter((r) => r.status === 'fulfilled' && r.value.length > 0)
    .map((r) => r.value);

  const picked = [];
  const seenInBatch = new Set();
  let round = 0;
  while (picked.length < BATCH_SIZE && buckets.some((b) => round < b.length)) {
    for (const bucket of buckets) {
      if (picked.length >= BATCH_SIZE) break;
      const item = bucket[round];
      if (!item || seenInBatch.has(item.link)) continue;
      seenInBatch.add(item.link);
      picked.push(item);
    }
    round++;
  }

  // 3. 并发调用智谱免费 API 提炼（总耗时约 3～6 秒）
  const summarized = await Promise.allSettled(
    picked.map(async (item) => {
      const ai = await summarizeWithZhipu(item);
      return buildArticleRecord(item, ai);
    })
  );

  const newlyAdded = summarized
    .filter((r) => r.status === 'fulfilled' && r.value)
    .map((r) => r.value);

  if (newlyAdded.length > 0) {
    const merged = [...newlyAdded, ...existing].slice(0, MAX_STORED);
    await store.setJSON('articles', merged);
  }

  console.log(
    JSON.stringify({
      feedsOk: buckets.length,
      feedsTotal: RSS_FEEDS.length,
      picked: picked.length,
      added: newlyAdded.length,
      total: Math.min(MAX_STORED, newlyAdded.length + existing.length)
    })
  );

  return {
    statusCode: 200,
    body: JSON.stringify({
      ok: true,
      feedsOk: buckets.length,
      feedsTotal: RSS_FEEDS.length,
      added: newlyAdded.length,
      total: Math.min(MAX_STORED, newlyAdded.length + existing.length)
    })
  };
};
