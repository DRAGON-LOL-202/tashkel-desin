import { api } from "../lib/api";
import type { SalesOrder, SalesOrderCreateInput, SalesOrderPatch, SalesProduct, SalesProductInput } from "../types";

// المبيعات الإلكترونية (للإدارة فقط). الدوال لا تستخدم this فيمكن تمريرها مباشرة إلى useResource.
export const salesService = {
  async listProducts(): Promise<SalesProduct[]> {
    const { products } = await api<{ products: SalesProduct[] }>("/sales/products");
    return products;
  },

  async createProduct(input: SalesProductInput): Promise<SalesProduct> {
    const { product } = await api<{ product: SalesProduct }>("/sales/products", { method: "POST", body: input });
    return product;
  },

  async updateProduct(id: string, input: Partial<SalesProductInput>): Promise<SalesProduct> {
    const { product } = await api<{ product: SalesProduct }>(`/sales/products/${id}`, { method: "PATCH", body: input });
    return product;
  },

  async removeProduct(id: string): Promise<void> {
    await api<{ ok: true }>(`/sales/products/${id}`, { method: "DELETE" });
  },

  /** أوردرات يوم واحد (YYYY-MM-DD) */
  async listOrders(date: string): Promise<SalesOrder[]> {
    const { orders } = await api<{ orders: SalesOrder[] }>("/sales/orders", { query: { date } });
    return orders;
  },

  /** أوردرات فترة (YYYY-MM-DD إلى YYYY-MM-DD) للتصدير الشهري، مرتبة بالتاريخ */
  async listOrdersRange(from: string, to: string): Promise<SalesOrder[]> {
    const { orders } = await api<{ orders: SalesOrder[] }>("/sales/orders", { query: { from, to } });
    return orders;
  },

  /** بحث برقم البوليصة أو اسم المقفل في كل الأيام */
  async searchOrders(q: string): Promise<SalesOrder[]> {
    const { orders } = await api<{ orders: SalesOrder[] }>("/sales/orders", { query: { q } });
    return orders;
  },

  /** الأوردرات المعلَّمة كمرتجع أو كملغي بانتظار المراجعة والإرجاع للمخزون */
  async listReturnsQueue(q?: string): Promise<SalesOrder[]> {
    const { orders } = await api<{ orders: SalesOrder[] }>("/sales/returns-queue", {
      query: q ? { q } : undefined,
    });
    return orders;
  },

  /** تأكيد إلغاء أوردر معلَّم بطلب إلغاء بعد التنفيذ مع إعادة المكوّنات السليمة للمخزون */
  async confirmCancelOrder(id: string, damagedComponentIds: string[] = []): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${id}/confirm-cancel`, {
      method: "POST",
      body: { damagedComponentIds },
    });
    return order;
  },

  async closers(): Promise<string[]> {
    const { closers } = await api<{ closers: string[] }>("/sales/closers");
    return closers;
  },

  async createOrder(input: SalesOrderCreateInput): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>("/sales/orders", { method: "POST", body: input });
    return order;
  },

  async updateOrder(id: string, patch: SalesOrderPatch): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${id}`, { method: "PATCH", body: patch });
    return order;
  },

  async removeOrder(id: string): Promise<void> {
    await api<{ ok: true }>(`/sales/orders/${id}`, { method: "DELETE" });
  },

  async addLine(orderId: string, productId: string, quantity = 1): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${orderId}/lines`, { method: "POST", body: { productId, quantity } });
    return order;
  },

  async setLineQuantity(orderId: string, lineId: string, quantity: number): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${orderId}/lines/${lineId}`, { method: "PATCH", body: { quantity } });
    return order;
  },

  async removeLine(orderId: string, lineId: string): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${orderId}/lines/${lineId}`, { method: "DELETE" });
    return order;
  },

  /** إضافة مكوّن من المخزون إلى بند داخل هذا الأوردر فقط (قبل التنفيذ) */
  async addComponent(orderId: string, lineId: string, itemId: string, quantity = 1): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${orderId}/lines/${lineId}/components`, { method: "POST", body: { itemId, quantity } });
    return order;
  },

  /** تعديل كمية مكوّن (للوحدة الواحدة من المنتج) داخل هذا الأوردر فقط */
  async setComponentQuantity(orderId: string, lineId: string, componentId: string, quantity: number): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${orderId}/lines/${lineId}/components/${componentId}`, { method: "PATCH", body: { quantity } });
    return order;
  },

  async removeComponent(orderId: string, lineId: string, componentId: string): Promise<SalesOrder> {
    const { order } = await api<{ order: SalesOrder }>(`/sales/orders/${orderId}/lines/${lineId}/components/${componentId}`, { method: "DELETE" });
    return order;
  },
};
