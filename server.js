require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json());
const path = require('path');
app.use(express.static(__dirname));

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_KEY in .env');
}

const supabase = createClient(
  process.env.SUPABASE_URL.trim(),
  process.env.SUPABASE_KEY.trim()
);

// جلب كل المتاجر من قاعدة البيانات
app.get('/api/stores', async (req, res) => {
  const { data, error } = await supabase
    .from('stores')
    .select('*')
    .order('id', { ascending: true });

  if (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
  res.json({ success: true, data });
});

// جلب منيو متجر محدد من قاعدة البيانات
app.get('/api/stores/:id/menu', async (req, res) => {
  const storeId = Number(req.params.id);

  const { data: storesList, error: storeErr } = await supabase
    .from('stores')
    .select('*')
    .eq('id', storeId);

  if (storeErr) {
    return res.status(500).json({ success: false, message: storeErr.message });
  }

  const store = storesList && storesList[0];
  if (!store) {
    return res.status(404).json({ success: false, message: 'المتجر غير موجود' });
  }

  const { data: menu, error: menuErr } = await supabase
    .from('menu_items')
    .select('*')
    .eq('store_id', storeId)
    .order('id', { ascending: true });

  if (menuErr) {
    return res.status(500).json({ success: false, message: menuErr.message });
  }

  res.json({
    success: true,
    storeName: store.name,
    deliveryFee: store.delivery_fee,
    menu
  });
});

// إنشاء طلب جديد وحساب الفاتورة وحفظه في جدول orders بقاعدة البيانات
app.post('/api/orders', async (req, res) => {
  console.log('BODY RECEIVED:', req.body);

  const { customerName, phone, address, storeId, items } = req.body || {};
  const numericStoreId = Number(storeId);

  if (!customerName || !phone || !address || !numericStoreId || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, message: 'البيانات غير مكتملة', received: req.body });
  }

  const { data: storesList, error: storeErr } = await supabase
    .from('stores')
    .select('*')
    .eq('id', numericStoreId);

  console.log('STORE QUERY:', { storesList, storeErr, numericStoreId });

  if (storeErr) {
    return res.status(500).json({ success: false, message: storeErr.message });
  }

  const store = storesList && storesList[0];
  if (!store) {
    return res.status(404).json({
      success: false,
      message: 'المتجر غير موجود',
      searchedId: numericStoreId
    });
  }

  const { data: menu, error: menuErr } = await supabase
    .from('menu_items')
    .select('*')
    .eq('store_id', store.id);

  if (menuErr) {
    return res.status(500).json({ success: false, message: menuErr.message });
  }

  let itemsTotal = 0;
  const detailedItems = [];

  for (const reqItem of items) {
    const menuItem = menu.find(m => Number(m.id) === Number(reqItem.itemId));
    const qty = Number(reqItem.qty) || 1;

    if (!menuItem || qty <= 0) {
      return res.status(400).json({ success: false, message: `صنف غير صالح: ${reqItem.itemId}` });
    }

    const lineTotal = menuItem.price * qty;
    itemsTotal += lineTotal;

    detailedItems.push({
      itemId: menuItem.id,
      name: menuItem.name,
      price: menuItem.price,
      qty,
      lineTotal
    });
  }

  const total = itemsTotal + store.delivery_fee;

  const { data: createdOrder, error: insertErr } = await supabase
    .from('orders')
    .insert([
      {
        customer_name: customerName,
        phone,
        address,
        store_id: store.id,
        items: detailedItems,
        items_total: itemsTotal,
        delivery_fee: store.delivery_fee,
        total,
        status: 'pending'
      }
    ])
    .select()
    .single();

  console.log('INSERT RESULT:', { createdOrder, insertErr });

  if (insertErr) {
    return res.status(500).json({ success: false, message: insertErr.message });
  }

  res.status(201).json({
    success: true,
    message: 'تم حفظ الطلب في قاعدة البيانات بنجاح',
    order: createdOrder
  });
});

// جلب جميع الطلبات من قاعدة البيانات
app.get('/api/orders', async (req, res) => {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .order('id', { ascending: false });

  if (error) {
    return res.status(500).json({ success: false, message: error.message });
  }

  res.json({ success: true, data });
});

// تحديث حالة الطلب في قاعدة البيانات
app.patch('/api/orders/:id/status', async (req, res) => {
  const orderId = Number(req.params.id);
  const { status } = req.body || {};

  const { data, error } = await supabase
    .from('orders')
    .update({ status })
    .eq('id', orderId)
    .select()
    .single();

  if (error || !data) {
    return res.status(404).json({ success: false, message: 'الطلب غير موجود أو تعذر التحديث' });
  }

  res.json({
    success: true,
    message: 'تم تحديث حالة الطلب في قاعدة البيانات',
    order: data
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});