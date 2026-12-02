/**
 * The accessible name of a shipping option's radio button: the option's
 * label, its delivery time when it has one, and its price, as a screen
 * reader should announce it ("Standard delivery, 2–4 business days,
 * KES 500.00") rather than the method's internal id.
 */
export function shippingOptionName(label: string, price: string, delivery?: string): string {
	return [label.trim(), delivery?.trim(), price.trim()].filter(Boolean).join(", ");
}
