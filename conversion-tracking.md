# Conversion Tracking

This plugin lets Freemius Checkout own the checkout UI and lets Conversion Bridge own analytics dispatch. The checkout script does not call GA4, Meta, or other platforms directly. It dispatches browser `CustomEvent` events on `document`, and Conversion Bridge custom events can listen for those events and forward them to GA4 or any connected platform.

Freemius reference: https://freemius.com/help/documentation/checkout/features/tracking-analytics/

## Data Model

Each product in `index.php` should have:

```php
[
    'product_id'   => 843,
    'public_key'   => 'pk_...',
    'product_name' => 'FooGallery',
    'product_slug' => 'foogallery',
    'default_plan' => 'pro',
    'plans'        => [
        13794 => 'pro-starter',
        2090  => 'pro-expert',
        14086 => 'commerce',
    ],
]
```

The public tracking payload uses slugs:

- `product_slug`: the configured product slug, for example `foogallery`.
- `plan_slug`: the configured plan slug, for example `pro-starter`.
- `default_plan`: the configured fallback plan slug, for example `pro`, used when the checkout URL or Freemius response does not include a configured plan ID.

Numeric Freemius IDs are still used internally to open the correct checkout, but they are not the public tracking identity.

## Checkout URLs

Planned product checkout:

```html
<a href="https://checkout.freemius.com/plugin/843/plan/13794/">Buy FooGallery Starter</a>
```

This opens FooGallery and tracks:

```json
{
  "product_slug": "foogallery",
  "plan_slug": "pro-starter"
}
```

Product without a configured plan:

```html
<a href="https://checkout.freemius.com/plugin/374/">Buy FooBox</a>
```

This opens FooBox and tracks:

```json
{
  "product_slug": "foobox",
  "plan_slug": "pro"
}
```

Path values always win over query string values. Query strings can add documented scalar Freemius checkout options such as coupon, billing cycle, discount, locale, layout, renewal/update, and user-prefill options, but they cannot override `product_id`, `plan_id`, or `licenses` from the path. Callback options and the object-valued `sandbox` option are not supported as checkout link query strings.

## Checkout Defaults

The Checkout tab at Settings > Freemius Checkout stores default Freemius checkout settings in an autoloaded WordPress option.

Current defaults:

```text
show_upsells=false
annual_discount=false
billing_cycle=none
```

These defaults are merged into every `FS.Checkout.open()` call. URL-specific values still override defaults, so a checkout link with `?billing_cycle=annual` opens with `annual` even though the saved default is `none`.

## Lifecycle

1. A checkout link is clicked.
2. The URL path is parsed for product, plan, and license quantity.
3. The plugin captures the exact hosted checkout URL, creates an attempt ID, and dispatches `fooplugins_checkout_attempt`.
4. The existing shared loader promise loads or reuses the warmed Freemius Checkout API.
5. `FS.Checkout.open()` is called with Freemius callbacks:
   - `track(event, data)` for advanced checkout steps.
   - `purchaseCompleted(response)` for confirmed Freemius purchases.
   - `success(response)` for the final redirect.
   - `cancel()` for customer-initiated modal closure.
6. A bounded observer confirms that a Freemius iframe is visible with non-zero dimensions before either opened event is dispatched.
7. Any critical error before visible open dispatches a controlled failure event and redirects the current page to the exact captured hosted checkout URL.
8. On success, the customer is redirected to the configured thank-you URL with lightweight slug params.
9. The thank-you page validates the stored transaction ID, currency, and value. Complete payloads dispatch `freemius_purchase_thank_you_viewed`; incomplete payloads dispatch `freemius_purchase_tracking_incomplete` instead.

## Events

All events are dispatched on `document` with `bubbles: true`.

| Event | Source | Purpose |
| --- | --- | --- |
| `fooplugins_checkout_attempt` | Accepted unmodified checkout activation | Diagnostic denominator before loading/opening. |
| `fooplugins_checkout_opened` | Visible checkout iframe | Confirms successful modal rendering and reports load time. |
| `fooplugins_checkout_open_failed` | Critical error or 10-second visibility timeout | Records a controlled failure immediately before hosted fallback. |
| `fooplugins_checkout_cancelled` | Freemius `cancel()` callback | Records customer closure and visible-open duration. |
| `freemius_checkout_opened` | Visible checkout iframe | Existing product-scoped `begin_checkout` source. |
| `freemius_checkout_load` | Freemius `track('load')` | Checkout loaded. |
| `freemius_checkout_billing_cycle_updated` | Freemius `track('billing-cycle-updated')` | Billing cycle changed. |
| `freemius_checkout_licenses_inc` | Freemius `track('licenses-inc')` | License quantity increased. |
| `freemius_checkout_licenses_dec` | Freemius `track('licenses-dec')` | License quantity decreased. |
| `freemius_checkout_coupon_added` | Freemius `track('coupon-added')` | Coupon applied. |
| `freemius_checkout_coupon_removed` | Freemius `track('coupon-removed')` | Coupon removed. |
| `freemius_checkout_coupon_updated` | Freemius `track('coupon-updated')` | Coupon changed by checkout logic. |
| `freemius_checkout_review_order` | Freemius `track('review-order')` | Buyer reached review step. |
| `freemius_checkout_complete` | Freemius `track('complete')` | Freemius checkout reports completion. |
| `freemius_purchase_confirmed` | Freemius `purchaseCompleted(response)` | Purchase confirmed by Freemius, includes revenue fields when available. |
| `freemius_checkout_success` | Freemius `success(response)` | Fired immediately before redirect. |
| `freemius_purchase_thank_you_viewed` | Thank-you page load | Final lifecycle marker after redirect. |
| `freemius_purchase_tracking_incomplete` | Thank-you page load | Diagnostic emitted instead of `purchase` when `transaction_id`, `currency`, or `value` is missing or invalid. |

Existing Freemius lifecycle events are emitted twice:

- Shared lifecycle event, for example `freemius_checkout_opened`.
- Product-scoped event, for example `foogallery_freemius_checkout_opened`.

Conversion Bridge custom events should listen to the product-scoped event names. That allows a separate validated event set per product without duplicate firing across every product on the site.

The four `fooplugins_checkout_*` reliability events are global and are emitted once per lifecycle transition. Conversion Bridge should listen to their exact unscoped names so diagnostics are not duplicated for every product.

The checkout plugin also creates and validates five FooGallery Plan Advisor listeners without emitting duplicate advisor or checkout events: `foogallery_plan_advisor_prompt_shown`, `foogallery_plan_advisor_opened`, `foogallery_plan_advisor_struggle_detected`, `foogallery_plan_advisor_recommended`, and `foogallery_plan_advisor_plan_selected`. The advisor plugin remains the event source.

The checkout plugin also creates and validates `docs_cta_impression` and `docs_cta_click` listeners for the documentation commercial bridge. The FooPlugins FSE Companion plugin remains the event source; the checkout plugin only manages the corresponding Conversion Bridge listener configuration.

The checkout plugin also creates and validates `plan_selected`, `cta_destination_visible`, and `cta_destination_timeout` listeners for the site purchase funnel. The FooPlugins FSE theme remains the event source. `cta_attempt` stays in the browser data layer for local debugging and is not forwarded because the verified visible destination is the useful reporting event.

## Reliability Diagnostic Payload

All four diagnostics include `attempt_id`, numeric `product_id`, numeric `plan_id`, numeric `licenses`, `billing_cycle`, boolean `is_trial`, controlled `cta_location`, and `checkout_mode=modal`. Opened adds `checkout_load_ms`; failure adds `failure_stage`, `error_code`, and `checkout_load_ms`; cancellation adds `checkout_open_duration_ms`.

`attempt_id` is intentionally high cardinality. Send it with the events for debugging and event pairing, but do not register it as a GA4 custom dimension. No raw exception, stack, email, name, token, license key, or payment data is included.

The hosted fallback is a checkout safety invariant. Once a normal click has been intercepted, SDK load errors, missing product configuration, handler errors, open errors, unexpected lifecycle errors, and render timeouts all call `window.location.assign()` with the original final anchor URL. Modified and middle clicks retain native browser behavior.

Any other Freemius `track` event is normalized by replacing non-alphanumeric characters with underscores. For example `paypal-express-checkout` becomes `freemius_checkout_paypal_express_checkout`.

## Event Payload

Base checkout events include fields like:

```json
{
  "checkout_id": "foogallery-pro-starter-mq2do7wg-we18peex",
  "category": "freemius_checkout",
  "product_slug": "foogallery",
  "plan_slug": "pro-starter",
  "product_name": "FooGallery",
  "billing_cycle": "none",
  "licenses": 1,
  "coupon": "SAVE20",
  "trial": "free",
  "affiliation": "Your Company",
  "checkout_stage": "checkout_opened"
}
```

Purchase events can add:

```json
{
  "transaction_id": "123456",
  "value": 49,
  "currency": "USD",
  "item_id": "foogallery",
  "item_name": "FooGallery",
  "item_variant": "pro-starter",
  "item_category": "Plugin",
  "quantity": 1,
  "price": 49,
  "items": [
    {
      "item_id": "foogallery",
      "item_name": "FooGallery",
      "item_variant": "pro-starter",
      "item_category": "Plugin",
      "price": 49,
      "quantity": 1,
      "currency": "USD"
    }
  ]
}
```

The plugin intentionally does not forward raw Freemius response data or buyer email addresses.

## Thank-You Redirect

On success, the plugin appends lightweight URL params to the configured `success_url`:

```text
/purchase-thanks/?fs_checkout_id=foogallery-pro-starter-mq2do7wg-we18peex&fs_product=foogallery&fs_plan=pro-starter&fs_transaction=123456
```

The full purchase context is also stored in `sessionStorage` before redirect. The thank-you page combines the URL params with the stored context and dispatches:

```text
freemius_purchase_thank_you_viewed
```

The thank-you event is only dispatched when the current path matches the configured success URL and the URL params match the purchase context stored in `sessionStorage` before redirect. If browser storage is unavailable, or if someone opens a crafted thank-you URL without the matching stored checkout context, the final thank-you purchase event is intentionally not emitted.

The GA4 purchase sender fails closed. A non-empty `transaction_id`, a three-letter `currency`, and a finite non-negative numeric `value` (including zero for trials) are required. When any requirement is missing, the plugin emits product-scoped `freemius_purchase_tracking_incomplete` with the controlled comma-separated `missing_fields` value and does not emit the source event mapped to GA4 `purchase`.

## Conversion Bridge Setup

Create a Conversion Bridge custom event for each lifecycle event you want to track.

The plugin includes an admin setup page at Settings > Freemius Checkout. Its global diagnostics panel creates and validates the four reliability events once, its FooGallery Plan Advisor panel creates and validates the five baseline advisor funnel events, its Documentation CTA bridge panel creates and validates the impression and click events, and its Site purchase funnel panel creates and validates pricing selection plus CTA destination events. The product panel creates and validates the product-scoped ecommerce events and the incomplete-purchase diagnostic.

Required baseline for a product such as FooGallery:

| Conversion Bridge custom event | Trigger | Selector | Event name | Platform event type |
| --- | --- | --- | --- | --- |
| Checkout opened | Event | `document` | `foogallery_freemius_checkout_opened` | `begin_checkout` |
| Review order | Event | `document` | `foogallery_freemius_checkout_review_order` | `add_payment_info` |
| Purchase confirmed | Event | `document` | `foogallery_freemius_purchase_confirmed` | `freemius_purchase_confirmed` |
| Incomplete purchase tracking | Event | `document` | `foogallery_freemius_purchase_tracking_incomplete` | `purchase_tracking_incomplete` |
| Thank-you purchase | Event | `document` | `foogallery_freemius_purchase_thank_you_viewed` | `purchase` |

Use only one event as the real GA4 `purchase` event. If purchase completion is defined as "the user reached the purchase thank-you page", use the product-scoped thank-you event, for example `foogallery_freemius_purchase_thank_you_viewed`, as `purchase` and keep the product-scoped confirmed event, for example `foogallery_freemius_purchase_confirmed`, as a custom diagnostic event. Mapping both as `purchase` will double count revenue.

Register aggregate GA4 dimensions for `product_id`, `plan_id`, `product_slug`, `plan_slug`, `billing_cycle`, `licenses`, `cta_location`, `checkout_mode`, `failure_stage`, `is_trial`, and `missing_fields`, plus a millisecond custom metric for `checkout_load_ms`. Leave `checkout_id`, `attempt_id`, `error_code`, and open duration unregistered. Build the reliability funnel from `fooplugins_checkout_attempt` to `fooplugins_checkout_opened` to the existing valid `purchase` event.

For advisor reporting, register only the low-cardinality fields needed for analysis, such as `advisor_version`, `open_reason`, `checkout_plan_slug`, `recommendation_reason`, `struggle_score`, `struggle_signals`, and `cta_location`. Send `advisor_session_id` for debugging and journey reconstruction, but do not register it as a GA4 custom dimension.

The advisor CTA uses `cta_location=plan_advisor_result`. This allows the existing checkout attempt, opened, failed, and cancelled diagnostics to isolate advisor-assisted checkout activity without creating parallel checkout lifecycle events. Advisor recommendation events expose `checkout_plan_slug` values that match the checkout plugin's canonical `plan_slug` values.

For documentation CTA reporting, use `source_page`, `feature`, `required_plan`, `experiment`, and `cta_action` to compare impression-to-click rates by module placement and purpose. Keep `destination` available in the event payload for link diagnostics, but do not register the full URL as a GA4 custom dimension. Do not configure a second GA4 sender for the matching `dataLayer` events when Conversion Bridge already forwards them, or the CTA events will be counted twice.

For pricing-card reporting, register `plan_key` and `offer_key` and use the existing `product_slug`, `billing_cycle`, and `experiment` dimensions. Treat `cta_destination_visible` as the successful same-page pricing/demo reach event and `cta_destination_timeout` as a non-key diagnostic. None of these site-funnel events are GA4 key events.

### FooPlugins GA4 property configuration

Property `385228454` uses the direct Google tag plus Conversion Bridge; no Google Tag Manager container is required for this contract. As configured on September 16, 2026:

- `purchase` is the only key event. Legacy `download` and `pricing_visit` key-event flags are disabled.
- Event-scoped dimensions are registered for `product_id`, `plan_id`, `product_slug`, `plan_slug`, `billing_cycle`, `licenses`, `cta_location`, `checkout_mode`, `is_trial`, `failure_stage`, `missing_fields`, `advisor_version`, `open_reason`, `checkout_plan_slug`, `recommendation_reason`, `struggle_score`, `struggle_signals`, `source_page`, `feature`, `required_plan`, `experiment`, `cta_action`, `plan_key`, and `offer_key`.
- `checkout_load_ms` is registered as the `Checkout Load Time` custom metric with the Milliseconds unit.
- Email redaction is enabled. URL query-parameter redaction is enabled for `fs_checkout_id` and `fs_transaction`.
- `transaction_id` and revenue fields use GA4's ecommerce schema and are not duplicated as custom definitions.

Custom definitions apply prospectively. Use Transactions and Purchase revenue, not raw `purchase` event count, as the authoritative ecommerce KPIs while historical incomplete events remain in the selected reporting range.

### Custom Parameters

In Conversion Bridge custom event parameters, use `%%e.detail.FIELD%%`. Conversion Bridge renders custom event listeners with the event argument named `e`.

Suggested parameters:

| Key | Value |
| --- | --- |
| `checkout_id` | `%%e.detail.checkout_id%%` |
| `product_slug` | `%%e.detail.product_slug%%` |
| `plan_slug` | `%%e.detail.plan_slug%%` |
| `checkout_stage` | `%%e.detail.checkout_stage%%` |
| `billing_cycle` | `%%e.detail.billing_cycle%%` |
| `licenses` | `%%e.detail.licenses%%` |
| `coupon` | `%%e.detail.coupon%%` |
| `transaction_id` | `%%e.detail.transaction_id%%` |
| `currency` | `%%e.detail.currency%%` |
| `value` | `%%e.detail.value%%` |
| `item_id` | `%%e.detail.item_id%%` |
| `item_name` | `%%e.detail.item_name%%` |
| `item_variant` | `%%e.detail.item_variant%%` |
| `quantity` | `%%e.detail.quantity%%` |
| `items` | `%%e.detail.items%%` |

For the Conversion Bridge event value field on the purchase event, use:

```text
%%e.detail.value%%
```

For GA4 purchase events, include `items=%%e.detail.items%%`. Conversion Bridge preserves this placeholder as a runtime JavaScript value, so GA4 receives an actual ecommerce `items` array instead of a string.

## Example Event Configurations

### Checkout Opened

Use this for top-of-funnel checkout starts.

```text
Trigger: Event
Selector: document
Event name: foogallery_freemius_checkout_opened
Event type: begin_checkout
Value: leave blank
```

Parameters:

```text
checkout_id=%%e.detail.checkout_id%%
product_slug=%%e.detail.product_slug%%
plan_slug=%%e.detail.plan_slug%%
billing_cycle=%%e.detail.billing_cycle%%
licenses=%%e.detail.licenses%%
coupon=%%e.detail.coupon%%
```

### Review Order

Use this to track users who reached the final review step before confirming payment.

```text
Trigger: Event
Selector: document
Event name: foogallery_freemius_checkout_review_order
Event type: add_payment_info
Value: leave blank
```

Parameters:

```text
checkout_id=%%e.detail.checkout_id%%
product_slug=%%e.detail.product_slug%%
plan_slug=%%e.detail.plan_slug%%
checkout_stage=%%e.detail.checkout_stage%%
currency=%%e.detail.currency%%
```

### Final Purchase On Thank-You Page

Use this if the source of truth for purchase completion is the redirect to `/purchase-thanks/`.

```text
Trigger: Event
Selector: document
Event name: foogallery_freemius_purchase_thank_you_viewed
Event type: purchase
Value: %%e.detail.value%%
```

Parameters:

```text
transaction_id=%%e.detail.transaction_id%%
checkout_id=%%e.detail.checkout_id%%
product_slug=%%e.detail.product_slug%%
plan_slug=%%e.detail.plan_slug%%
currency=%%e.detail.currency%%
value=%%e.detail.value%%
item_id=%%e.detail.item_id%%
item_name=%%e.detail.item_name%%
item_variant=%%e.detail.item_variant%%
quantity=%%e.detail.quantity%%
items=%%e.detail.items%%
```

## Debugging

Paste this into the browser console on a checkout page to inspect emitted events:

```js
[
  "fooplugins_checkout_attempt",
  "fooplugins_checkout_opened",
  "fooplugins_checkout_open_failed",
  "fooplugins_checkout_cancelled",
  "freemius_checkout_opened",
  "freemius_checkout_load",
  "freemius_checkout_billing_cycle_updated",
  "freemius_checkout_licenses_inc",
  "freemius_checkout_licenses_dec",
  "freemius_checkout_coupon_added",
  "freemius_checkout_coupon_removed",
  "freemius_checkout_coupon_updated",
  "freemius_checkout_review_order",
  "freemius_checkout_complete",
  "freemius_purchase_confirmed",
  "freemius_checkout_success",
  "freemius_purchase_thank_you_viewed",
  "freemius_purchase_tracking_incomplete",
  "foogallery_freemius_checkout_opened",
  "foogallery_freemius_checkout_review_order",
  "foogallery_freemius_purchase_confirmed",
  "foogallery_freemius_purchase_thank_you_viewed",
  "foogallery_freemius_purchase_tracking_incomplete"
].forEach(function(eventName){
  document.addEventListener(eventName, function(e){
    console.log(eventName, e.detail);
  });
});
```

The thank-you event cannot be tested by opening a crafted URL by itself. To test it manually, first create a matching stored purchase context in the browser console, then open the matching thank-you URL:

```js
sessionStorage.setItem(
  "fooplugins_freemius_checkout:test-123",
  JSON.stringify({
    checkout_id: "test-123",
    category: "freemius_checkout",
    product_slug: "foogallery",
    plan_slug: "pro-starter",
    product_name: "FooGallery",
    transaction_id: "txn-123",
    value: 49,
    currency: "USD",
    item_id: "foogallery",
    item_name: "FooGallery",
    item_variant: "pro-starter",
    quantity: 1,
    items: [
      {
        item_id: "foogallery",
        item_name: "FooGallery",
        item_variant: "pro-starter",
        quantity: 1,
        price: 49,
        currency: "USD"
      }
    ]
  })
);
```

```text
/purchase-thanks/?fs_checkout_id=test-123&fs_product=foogallery&fs_plan=pro-starter&fs_transaction=txn-123
```

That should emit `freemius_purchase_thank_you_viewed` only when `/purchase-thanks/` is the configured success URL path and the transaction ID, currency, and value are valid. Remove one of those fields from the stored context to verify that `freemius_purchase_tracking_incomplete` is emitted instead and that the purchase event is suppressed.
