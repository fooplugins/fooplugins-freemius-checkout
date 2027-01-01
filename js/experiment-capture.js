(function(root){
	"use strict";
	const attempts = new Map();
	const STORAGE_KEY = "fooplugins_experiment_checkout_v1";
	const MAX_AGE = 59 * 24 * 60 * 60 * 1000; // Server receipts expire after 60 days.
	let activeUrls = null;
	const validId = function(value){
		if (typeof value !== "string" && !Number.isSafeInteger(value)) return null;
		const id = String(value);
		return /^[A-Za-z0-9._:-]{1,190}$/.test(id) ? id : null;
	};
	const validUrls = function(urls){
		try { return urls && typeof urls.start === "string" && typeof urls.callback === "string" &&
			new URL(urls.start).origin === root.location.origin && new URL(urls.callback).origin === root.location.origin; }
		catch (error){ return false; }
	};
	const getStorage = function(){ try { return root.sessionStorage; } catch (error){ return null; } };
	const jobKey = function(kind, refs){
		return kind + ":" + ["payment_id", "subscription_id", "license_id"]
			.map(function(field){ return refs[field] ? field + "=" + refs[field] : ""; }).filter(Boolean).join(":");
	};
	const persist = function(){
		const target = getStorage();
		if (!target) return;
		try {
			const now = Date.now();
			const records = Array.from(attempts.values()).filter(function(attempt){
				return now - attempt.createdAt < MAX_AGE && (attempt.receipt || attempt.queue.length || attempt.acked.size);
			})
				.slice(-50).map(function(attempt){ return {
					checkoutId: attempt.checkoutId, productId: attempt.productId, createdAt: attempt.createdAt,
					receipt: attempt.receipt, jobs: attempt.queue.map(function(job){ return {kind: job.kind, refs: job.refs}; }),
					acked: Array.from(attempt.acked).slice(-50)
				}; });
			target.setItem(STORAGE_KEY, JSON.stringify(records));
		} catch (error){} // Storage can be disabled; the checkout remains usable.
	};
	const restore = function(){
		const target = getStorage();
		if (!target) return;
		let records;
		try { records = JSON.parse(target.getItem(STORAGE_KEY) || "[]"); } catch (error){ records = []; }
		if (!Array.isArray(records)) records = [];
		const now = Date.now();
		records.slice(-50).forEach(function(record){
			const checkoutId = validId(record && record.checkoutId);
			const productId = Number(record && record.productId);
			if (!checkoutId || !Number.isSafeInteger(productId) || productId < 1 || !Number.isSafeInteger(record.createdAt) ||
				record.createdAt > now || now - record.createdAt >= MAX_AGE || attempts.has(checkoutId)) return;
			if (!record.receipt && (!Array.isArray(record.jobs) || !record.jobs.length)) return;
			const attempt = {checkoutId: checkoutId, productId: productId, createdAt: record.createdAt,
				receipt: typeof record.receipt === "string" && record.receipt.length < 1024 ? record.receipt : null,
				queue: [], acked: new Set(Array.isArray(record.acked) ? record.acked.filter(function(key){ return typeof key === "string" && key.length < 240; }).slice(-50) : []),
				pending: null};
			if (Array.isArray(record.jobs)) record.jobs.slice(0, 50).forEach(function(job){
				if (!job || !["trial_start", "checkout_reference"].includes(job.kind) || !job.refs || typeof job.refs !== "object") return;
				const refs = {};
				["payment_id", "subscription_id", "license_id"].forEach(function(field){ if (validId(job.refs[field])) refs[field] = validId(job.refs[field]); });
				if (job.kind === "checkout_reference" && !Object.keys(refs).length) return;
				const key = jobKey(job.kind, refs);
				if (!attempt.acked.has(key) && !attempt.queue.some(function(queued){ return queued.key === key; })) attempt.queue.push({kind: job.kind, refs: refs, key: key, sending: false});
			});
			attempts.set(checkoutId, attempt);
		});
		persist(); // Expired and malformed records are removed.
	};
	const postOnce = function(url, payload){
		try { return fetch(url, {
			method: "POST", credentials: "same-origin", keepalive: true,
			headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)
		}).then(function(response){ return response.ok ? response.json() : null; }).catch(function(){ return null; }); }
		catch (error){ return Promise.resolve(null); }
	};
	const post = function(url, payload){
		return postOnce(url, payload).then(function(result){ return result || postOnce(url, payload); });
	};
	const identifiers = function(response){
		const purchase = response && response.purchase && typeof response.purchase === "object" ? response.purchase : {};
		const trial = response && response.trial && typeof response.trial === "object" ? response.trial : null;
		const refs = [];
		// purchase.id can denote a subscription. Only explicitly typed IDs cross this boundary.
		[["payment_id", purchase.payment_id], ["subscription_id", purchase.subscription_id], ["license_id", purchase.license_id], ["license_id", trial && trial.license_id]].forEach(function(pair){
			const id = validId(pair[1]);
			if (id && !refs.some(function(ref){ return ref[pair[0]] === id; })) refs.push({[pair[0]]: id});
		});
		return {trial: !!trial || (purchase.trial_ends !== undefined && purchase.trial_ends !== null), refs: refs};
	};
	const enqueue = function(attempt, kind, refs){
		const key = jobKey(kind, refs);
		if (attempt.acked.has(key) || attempt.queue.some(function(job){ return job.key === key; })) return;
		attempt.queue.push({kind: kind, refs: refs, key: key, sending: false});
		persist(); // Save the minimal report before redirect can occur.
	};
	const flush = function(attempt){
		if (!attempt.receipt || !activeUrls) return Promise.resolve();
		const jobs = attempt.queue.filter(function(job){ return !job.sending; });
		return Promise.all(jobs.map(function(job){
			job.sending = true;
			return post(activeUrls.callback, {receipt: attempt.receipt, kind: job.kind, references: Object.assign({checkout_id: attempt.checkoutId}, job.refs)}).then(function(result){
				job.sending = false;
				if (result && Number.isSafeInteger(result.event_id) && result.event_id > 0){
					attempt.acked.add(job.key);
					attempt.queue = attempt.queue.filter(function(queued){ return queued !== job; });
					persist();
				}
			});
		}));
	};
	const ensureStart = function(attempt){
		if (attempt.receipt) return flush(attempt);
		if (attempt.pending) return attempt.pending;
		if (!activeUrls) return Promise.resolve();
		attempt.pending = post(activeUrls.start, {product_id: attempt.productId, checkout_id: attempt.checkoutId}).then(function(result){
			if (result && typeof result.receipt === "string" && result.receipt.length < 1024){
				attempt.receipt = result.receipt;
				persist();
				return flush(attempt);
			}
		}).finally(function(){ attempt.pending = null; });
		return attempt.pending;
	};
	const api = {
		resume: function(config){
			if (!validUrls(config)) return;
			activeUrls = {start: config.start, callback: config.callback};
			restore();
			attempts.forEach(function(attempt){ ensureStart(attempt); });
		},
		start: function(urls, context){
			if (!validUrls(urls)) return;
			activeUrls = {start: urls.start, callback: urls.callback};
			const checkoutId = validId(context && context.checkout_id);
			const productId = Number(context && context.product_id);
			if (!checkoutId || !Number.isSafeInteger(productId) || productId < 1) return;
			let attempt = attempts.get(checkoutId);
			if (!attempt){
				attempt = {checkoutId: checkoutId, productId: productId, createdAt: Date.now(), receipt: null, queue: [], acked: new Set(), pending: null};
				attempts.set(checkoutId, attempt);
				persist();
			}
			ensureStart(attempt);
		},
		complete: function(context, response){
			const checkoutId = validId(context && context.checkout_id);
			const attempt = attempts.get(checkoutId);
			if (!attempt) return null;
			const found = identifiers(response);
			if (found.trial) enqueue(attempt, "trial_start", {});
			found.refs.forEach(function(ref){
				enqueue(attempt, "checkout_reference", ref);
			});
			const pending = ensureStart(attempt);
			return {pending: attempt.receipt ? null : pending};
		}
	};
	root.FooExperimentCapture = api;
	if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
