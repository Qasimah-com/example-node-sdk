// The store's own price list, shared by every demo backend (Node, PHP, .NET, Java). The browser
// sends product ids and quantities only; prices and totals are always computed here.
import { readFileSync } from 'node:fs';

const catalogue = JSON.parse(readFileSync(new URL('../../../demo-catalogue.json', import.meta.url), 'utf8'));
export const PRODUCTS = catalogue.products;
export const SHIPPING = catalogue.shipping;

const halalas = (value) => Math.round(value * 100);
const riyals = (value) => value / 100;

/** Prices a basket from product ids; throws on an unknown product or a bad quantity. */
export function priceBasket(lines) {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error('basket is empty');
  const items = lines.map((line) => {
    const product = PRODUCTS.find((p) => p.id === line?.productId);
    const quantity = Number(line?.quantity);
    if (!product) throw new Error(`unknown product ${line?.productId}`);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new Error('quantity must be 1–10');
    return { product, quantity, total: halalas(product.price) * quantity };
  });
  const subtotal = items.reduce((sum, item) => sum + item.total, 0);
  const shipping = halalas(SHIPPING);
  return {
    items: items.map(({ product, quantity, total }) => ({ product, quantity, totalAmount: riyals(total) })),
    subtotal: riyals(subtotal),
    shipping: riyals(shipping),
    total: riyals(subtotal + shipping),
  };
}
