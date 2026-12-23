import { DEFAULT_PAYMENT_PROVIDER_ID, getPaymentProvider } from "./registry";

/**
 * Whether the shop's payment provider (`settings:paymentProvider`) takes
 * payment in `currency`. A provider that isn't registered says nothing about
 * currencies, so nothing is ruled out.
 */
export function providerTakesCurrency(providerId: unknown, currency: string): boolean {
	const id =
		typeof providerId === "string" && providerId ? providerId : DEFAULT_PAYMENT_PROVIDER_ID;
	return getPaymentProvider(id)?.supportsCurrency(currency) ?? true;
}
