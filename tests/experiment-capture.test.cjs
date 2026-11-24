const assert = require('node:assert/strict');
const test = require('node:test');

test('queues early completion, keeps only typed IDs and deduplicates callbacks', async () => {
	const calls = [];
	let resolveStart;
	global.window = {location: {origin: 'https://example.test'}};
	global.fetch = (url, options) => {
		calls.push({url, options, body: JSON.parse(options.body)});
		if (url.endsWith('/start')) return new Promise(resolve => { resolveStart = resolve; });
		return Promise.resolve({ok: true, json: async () => ({event_id: 2})});
	};
	delete require.cache[require.resolve('../js/experiment-capture.js')];
	const capture = require('../js/experiment-capture.js');
	const context = {product_id: 843, checkout_id: 'checkout_1'};
	capture.start({start: 'https://example.test/wp-json/checkout/start', callback: 'https://example.test/wp-json/checkout/callback'}, context);
	const response = {user: {email: 'private@example.test'}, purchase: {id: 999, subscription_id: 123, license_id: 456, gross: 99}, trial: {license_id: 456}};
	const early = capture.complete(context, response);
	assert.ok(early.pending);
	assert.equal(calls.length, 1);
	resolveStart({ok: true, json: async () => ({receipt: 'signed_receipt'})});
	await early.pending;
	capture.complete(context, response);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(calls.map(call => call.body.kind), [undefined, 'trial_start', 'checkout_reference', 'checkout_reference']);
	assert.deepEqual(calls.slice(2).map(call => call.body.references), [
		{checkout_id: 'checkout_1', subscription_id: '123'},
		{checkout_id: 'checkout_1', license_id: '456'}
	]);
	for (const call of calls) {
		assert.equal(call.options.keepalive, true);
		assert.equal(call.options.credentials, 'same-origin');
		assert.ok(!JSON.stringify(call.body).includes('private@example.test'));
		assert.ok(!JSON.stringify(call.body).includes('gross'));
		assert.ok(!JSON.stringify(call.body).includes('payment_id'));
	}
	capture.complete(context, {purchase: {payment_id: 'pay_7'}});
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(calls.at(-1).body.references, {checkout_id: 'checkout_1', payment_id: 'pay_7'});
});

test('legacy purchase trial marker records a trial start', async () => {
	const calls = [];
	global.window = {location: {origin: 'https://example.test'}};
	global.fetch = async (url, options) => {
		calls.push({url, body: JSON.parse(options.body)});
		return {ok: true, json: async () => url.endsWith('/start') ? {receipt: 'signed_receipt'} : {event_id: 2}};
	};
	delete require.cache[require.resolve('../js/experiment-capture.js')];
	const capture = require('../js/experiment-capture.js');
	const urls = {start: 'https://example.test/start', callback: 'https://example.test/callback'};
	const context = {product_id: 843, checkout_id: 'legacy_1'};
	capture.start(urls, context);
	await new Promise(resolve => setImmediate(resolve));
	capture.complete(context, {purchase: {trial_ends: '2026-12-01', license_id: 123}});
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(calls.map(call => call.body.kind), [undefined, 'trial_start', 'checkout_reference']);
});

test('new page replays a slow start and acknowledges pending reports without buyer data', async () => {
	const memory = new Map();
	const sessionStorage = {getItem: key => memory.get(key) || null, setItem: (key, value) => memory.set(key, value)};
	global.window = {location: {origin: 'https://example.test'}, sessionStorage};
	const urls = {start: 'https://example.test/start', callback: 'https://example.test/callback'};
	let calls = [];
	global.fetch = (url, options) => {
		calls.push({url, body: JSON.parse(options.body)});
		if (url.endsWith('/start')) return new Promise(() => {}); // Old page navigates before its response.
		return Promise.resolve({ok: true, json: async () => ({event_id: 2})});
	};
	const fresh = () => { delete require.cache[require.resolve('../js/experiment-capture.js')]; return require('../js/experiment-capture.js'); };
	let capture = fresh();
	const context = {product_id: 843, checkout_id: 'slow_1'};
	capture.start(urls, context);
	capture.complete(context, {user: {email: 'buyer@example.test'}, purchase: {subscription_id: 501, gross: 199}, trial: {license_id: 502}});
	assert.equal(calls.length, 1);
	assert.ok(!memory.get('fooplugins_experiment_checkout_v1').includes('buyer@example.test'));
	assert.ok(!memory.get('fooplugins_experiment_checkout_v1').includes('gross'));
	assert.equal(JSON.parse(memory.get('fooplugins_experiment_checkout_v1'))[0].jobs.length, 3);

	// Navigation creates a new producer and the server returns the same idempotent receipt.
	calls = [];
	global.fetch = async (url, options) => {
		calls.push({url, body: JSON.parse(options.body)});
		return {ok: true, json: async () => url.endsWith('/start') ? {receipt: 'signed_receipt'} : {event_id: 2}};
	};
	capture = fresh();
	capture.resume(urls);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(calls.map(call => call.body.kind), [undefined, 'trial_start', 'checkout_reference', 'checkout_reference']);
	let saved = JSON.parse(memory.get('fooplugins_experiment_checkout_v1'))[0];
	assert.equal(saved.jobs.length, 0);
	assert.equal(saved.acked.length, 3);

	// A further reload has no duplicate callback work.
	calls = [];
	capture = fresh();
	capture.resume(urls);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(calls.length, 0);
});

test('failed callback persists for replay after navigation and expires old records', async () => {
	const memory = new Map();
	const sessionStorage = {getItem: key => memory.get(key) || null, setItem: (key, value) => memory.set(key, value)};
	global.window = {location: {origin: 'https://example.test'}, sessionStorage};
	const urls = {start: 'https://example.test/start', callback: 'https://example.test/callback'};
	let callbackCalls = 0;
	global.fetch = async (url) => {
		if (url.endsWith('/callback')) { callbackCalls++; throw new Error('lost callback'); }
		return {ok: true, json: async () => ({receipt: 'signed_receipt'})};
	};
	const fresh = () => { delete require.cache[require.resolve('../js/experiment-capture.js')]; return require('../js/experiment-capture.js'); };
	let capture = fresh();
	const context = {product_id: 843, checkout_id: 'retry_1'};
	capture.start(urls, context);
	await new Promise(resolve => setImmediate(resolve));
	capture.complete(context, {purchase: {payment_id: 709}});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(callbackCalls, 2);
	assert.equal(JSON.parse(memory.get('fooplugins_experiment_checkout_v1'))[0].jobs.length, 1);
	global.fetch = async (url) => ({ok: true, json: async () => url.endsWith('/callback') ? {event_id: 33} : {receipt: 'signed_receipt'}});
	capture = fresh();
	capture.resume(urls);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(JSON.parse(memory.get('fooplugins_experiment_checkout_v1'))[0].jobs.length, 0);
	const expired = JSON.parse(memory.get('fooplugins_experiment_checkout_v1'));
	expired[0].createdAt = Date.now() - 60 * 24 * 60 * 60 * 1000;
	memory.set('fooplugins_experiment_checkout_v1', JSON.stringify(expired));
	capture = fresh();
	capture.resume(urls);
	assert.deepEqual(JSON.parse(memory.get('fooplugins_experiment_checkout_v1')), []);
});
