const { test, mock } = require('node:test');
const assert = require('node:assert/strict');

process.env.GEMINI_API_KEY = 'test';

let request;
const sdk = require.resolve('@google/genai');
require.cache[sdk] = {
  id: sdk,
  filename: sdk,
  loaded: true,
  exports: {
    GoogleGenAI: class {
      models = {
        generateContent: async (options) => {
          request = options;
          return { text: 'We have margherita.' };
        },
      };
    },
  },
};

const models = Object.fromEntries(
  ['Conversation', 'Message', 'Product', 'Category', 'FAQ', 'Setting'].map((name) => [name, require(`../src/models/${name}`)])
);
const { chat } = require('../src/services/ai.service');

/** A query whose chained calls all return itself and which resolves to the given rows */
const query = (rows) => {
  const q = { then: (resolve) => resolve(rows) };
  for (const method of ['sort', 'limit', 'populate', 'lean']) q[method] = () => q;
  return q;
};

test('the assistant receives the menu as its system instruction', async () => {
  mock.method(models.Setting, 'findOne', async () => ({ aiEnabled: true, restaurantName: { en: 'Food Express' }, currency: 'EGP' }));
  mock.method(models.Conversation, 'create', async () => ({ _id: 'c1' }));
  mock.method(models.Message, 'create', async () => ({}));
  mock.method(models.Message, 'find', () => query([{ role: 'user', content: 'What pizza do you have?' }]));
  mock.method(models.Category, 'find', () => query([{ _id: 'cat', name: { en: 'Pizza' } }]));
  mock.method(models.Product, 'find', () => query([{ category: 'cat', name: { en: 'Margherita' }, price: 80, available: true }]));
  mock.method(models.FAQ, 'find', () => query([]));

  const { reply } = await chat('u1', 'What pizza do you have?');

  assert.equal(reply, 'We have margherita.');
  assert.match(request.config.systemInstruction, /Pizza - Margherita: 80 EGP \(Available\)/);
  assert.deepEqual(request.contents, [{ role: 'user', parts: [{ text: 'What pizza do you have?' }] }]);
});
