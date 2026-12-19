// 定时自动抓取 RSS 资讯 → 调智谱免费 API 提炼成知脉卡片 JSON → 存入 Netlify Blobs
// 调度周期见 netlify.toml: schedule = "0 */6 * * *"（每 6 小时执行一次）
const { getStore } = require('@netlify/blobs');

const ZHIPU_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

// 精选公开、稳定、无反爬的 AI / 科技 RSS 源（可按需增减）
const RSS_FEEDS = [
  { name: '少数派', url: 'https://sspai.com/feed', topicId: 't_workflow', domainId: 'dom_work' },
  { name: 'OpenAI Blog', url: 'https://openai.com/news/rss.xml', topicId: 't_trend', domainId: 'dom_trend' },
  { name: 'Hacker News AI', url: 'https://hnrss.org/newest?q=LLM+OR+Agent+OR+RAG&points=30', topicId: 't_agent', domainId: 'dom_build' }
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
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml, feed) {
  const items = [];
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  for (const blk of blocks.slice(0, 6)) {
    const title = stripHtml((blk.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
    const link = stripHtml((blk.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1]);
    const desc = stripHtml((blk.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1]);
    const pubDate = stripHtml((blk.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1]);
    if (title && link) {
      items.push({ title, link, desc: desc.slice(0, 1200), pubDate, feed });
    }
  }
  return items;
}

async function summarizeWithZhipu(item) {
  const apiKey = process.env.ZHIPU_API_KEY;
  if (!apiKey) return null;
  const model = process.env.ZHIPU_MODEL || 'glm-4-flash';

  const resp = await fetch(ZHIPU_ENDPOINT, {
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
            '你是「知脉」AI 科普编辑。请只输出纯 JSON（不要 markdown 代码块），字段：' +
            'title(简洁中文标题<=22字), planetLabel(<=8字短标签), plainOneLine(一句话大白话速览<=42字), ' +
            'plainPoints(3条要点字符串数组), difficulty("beginner"|"work"|"pro"), ' +
            'quizQuestion(1个10秒理解小测题干), quizOptions(3条 {key:"A"|"B"|"C", text, correct:boolean})。'
        },
        {
          role: 'user',
          content: `来源：${item.feed.name}\n原标题：${item.title}\n摘要：${item.desc}`
        }
      ]
    })
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  const raw = (data.choices?.[0]?.message?.content || '').trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '');
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

exports.handler = async () => {
  const store = getStore('knowmesh-articles');
  const existing = (await store.get('articles', { type: 'json' })) || [];
  const existingUrls = new Set(existing.map((a) => a.sourceUrl));

  // 1. 拉取全部 RSS 源，筛出未入库的新文章
  const candidates = [];
  for (const feed of RSS_FEEDS) {
    try {
      const resp = await fetch(feed.url, { headers: { 'User-Agent': 'KnowMeshBot/1.0' } });
      if (!resp.ok) continue;
      const xml = await resp.text();
      for (const it of parseRssItems(xml, feed)) {
        if (!existingUrls.has(it.link)) candidates.push(it);
      }
    } catch (_) {
      // 单个源超时不影响整体
    }
  }

  // 2. 每次定时任务只提炼最多 2 篇，保证稳定不超时、不超免费额度
  const newlyAdded = [];
  for (const item of candidates.slice(0, 2)) {
    const ai = await summarizeWithZhipu(item);
    const id = 'auto_' + Buffer.from(item.link).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(-10);
    const today = new Date().toISOString().slice(0, 10);
    newlyAdded.push({
      id,
      kind: 'article',
      topicId: item.feed.topicId,
      domainId: item.feed.domainId,
      mainConceptId: item.feed.topicId === 't_agent' ? 'c_agent' : item.feed.topicId === 't_workflow' ? 'c_workflow' : 'c_genui',
      concepts: [item.feed.topicId === 't_agent' ? 'c_agent' : 'c_rag'],
      difficulty: ai?.difficulty || 'beginner',
      readMins: 2,
      planetLabel: ai?.planetLabel || item.title.slice(0, 8),
      title: ai?.title || item.title,
      hook: ai?.plainOneLine || item.desc.slice(0, 60),
      plainOneLine: ai?.plainOneLine || item.desc.slice(0, 60),
      plainPoints: Array.isArray(ai?.plainPoints) && ai.plainPoints.length ? ai.plainPoints : [item.desc.slice(0, 80) || '点击下方原文链接查看完整内容。'],
      rawBody: item.desc || item.title,
      sourceName: item.feed.name,
      author: item.feed.name,
      publishedAt: item.pubDate ? item.pubDate.slice(0, 16) : today,
      sourceUrl: item.link,
      verificationStatus: '自动抓取·待人工复核',
      quickQuiz: ai?.quizQuestion && Array.isArray(ai?.quizOptions)
        ? { question: ai.quizQuestion, options: ai.quizOptions }
        : {
            question: `这篇来自「${item.feed.name}」的资讯核心想说明什么？`,
            options: [
              { key: 'A', text: (ai?.plainOneLine || item.title).slice(0, 26), correct: true },
              { key: 'B', text: '与 AI 或效率工具无关的纯娱乐新闻', correct: false },
              { key: 'C', text: '完全无法查证来源的传闻', correct: false }
            ]
          }
    });
  }

  if (newlyAdded.length > 0) {
    const merged = [...newlyAdded, ...existing].slice(0, 60); // 保留最新 60 篇，控制体积
    await store.setJSON('articles', merged);
  }

  return {
    statusCode: 200,
    body: JSON.stringify({
      ok: true,
      added: newlyAdded.length,
      total: newlyAdded.length + existing.length
    })
  };
};
