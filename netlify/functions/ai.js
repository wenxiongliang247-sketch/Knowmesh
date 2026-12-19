// 统一智谱免费 API 代理接口（API Key 仅保存在 Netlify 环境变量中，前端零暴露）
const ZHIPU_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

async function callZhipu(messages, temperature = 0.4) {
  const apiKey = process.env.ZHIPU_API_KEY;
  if (!apiKey) {
    throw new Error('Missing ZHIPU_API_KEY environment variable');
  }
  const model = process.env.ZHIPU_MODEL || 'glm-4-flash';
  const resp = await fetch(ZHIPU_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({ model, messages, temperature })
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Zhipu API error ${resp.status}: ${errText.slice(0, 200)}`);
  }
  const data = await resp.json();
  return data.choices?.[0]?.message?.content || '';
}

function jsonReply(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS'
    },
    body: JSON.stringify(body)
  };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return jsonReply(200, { ok: true });
  if (event.httpMethod !== 'POST') return jsonReply(405, { error: 'Method Not Allowed' });

  try {
    const { action, payload = {} } = JSON.parse(event.body || '{}');

    if (action === 'critique_canvas') {
      const text = await callZhipu([
        { role: 'system', content: '你是知脉 AI 学习伙伴，请用大白话在 120 字以内点评用户的想法节点，并给出 1 个可立刻尝试的下一步问题。' },
        { role: 'user', content: `标题：${payload.title || ''}\n笔记：${payload.note || ''}` }
      ], 0.6);
      return jsonReply(200, { ok: true, text });
    }

    if (action === 'summarize_import') {
      const raw = await callZhipu([
        {
          role: 'system',
          content: '你是 AI 知识科普编辑。请只输出纯 JSON，不要 markdown 代码块。字段：plainOneLine(35字内大白话总结), plainPoints(3条字符串数组), quizQuestion(一句话选择题), quizOptions(3条 {key:"A|B|C", text, correct:boolean})。'
        },
        { role: 'user', content: `标题：${payload.title || ''}\n正文：\n${(payload.content || '').slice(0, 3200)}` }
      ], 0.3);
      return jsonReply(200, { ok: true, raw });
    }

    const fallback = await callZhipu([
      { role: 'system', content: '你是知脉 AI 学习助手，回答简洁、通俗、有条理。' },
      { role: 'user', content: JSON.stringify(payload).slice(0, 2000) }
    ], 0.5);
    return jsonReply(200, { ok: true, text: fallback });
  } catch (err) {
    return jsonReply(500, { ok: false, error: err.message });
  }
};
