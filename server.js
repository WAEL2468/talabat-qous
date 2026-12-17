require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_KEY || '').trim();

if (!supabaseUrl || !supabaseKey) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_KEY in environment variables');
}

const supabase = (supabaseUrl && supabaseKey)
  ? createClient(supabaseUrl, supabaseKey)
  : null;

// التأكد من جاهزية الاتصال بقاعدة البيانات قبل تنفيذ أي طلب API
function requireSupabase(req, res, next) {
  if (!supabase) {
    return res.status(500).json({
      success: false,
      message: 'متغيرات البيئة SUPABASE_URL أو SUPABASE_KEY غير مضافة في Vercel'
    });
  }
  next();
}

// دالة للتحقق من صلاحية الأدمن
function requireAdmin(req, res, next) {
  const adminPassword = process.env.ADMIN_PASSWORD;
  // إذا لم تضبط ADMIN_PASSWORD في .env بعد، يسمح بالمرور مؤقتاً للتجربة
  if (!adminPassword) return next();

  const provided = req.headers['x-admin-password'];
  if (provided !== adminPassword) {
    return res.status(401).json({ success: false, message: 'غير مصرح - كلمة مرور الإدارة غير صحيحة' });
  }
  next();
}

// مسارات الصفحات الرئيسية
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

// جلب كل المتاجر من قاعدة البيانات
app.get('/api/stores', requireSupabase, async (req, res) => {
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
app.get('/api/stores/:id/menu', requireSupabase, async (req, res) => {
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
    isOpen: store.is_open !== false,
    menu
  });
});

// إنشاء طلب جديد وحساب الفاتورة وحفظه في جدول orders بقاعدة البيانات
app.post('/api/orders', requireSupabase, async (req, res) => {
  console.log('BODY RECEIVED:', req.body);

  const {
    customerName,
    phone,
    address,
    storeId,
    items,
    paymentMethod,
    paymentRef,
    lat,
    lng
  } = req.body || {};

  const numericStoreId = Number(storeId);

  if (!customerName || !phone || !address || !numericStoreId || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, message: 'البيانات غير مكتملة', received: req.body });
  }

  const finalPaymentMethod = paymentMethod || 'cash';
  if ((finalPaymentMethod === 'vodafone_cash' || finalPaymentMethod === 'instapay') && !String(paymentRef || '').trim()) {
    return res.status(400).json({ success: false, message: 'يرجى إدخال رقم عملية التحويل لإثبات الدفع' });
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

  if (store.is_open === false) {
    return res.status(400).json({ success: false, message: 'عذراً، هذا المتجر مغلق حالياً' });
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

    if (menuItem.is_available === false) {
      return res.status(400).json({ success: false, message: `الصنف غير متاح حالياً: ${menuItem.name}` });
    }

    const lineTotal = Number(menuItem.price) * qty;
    itemsTotal += lineTotal;

    detailedItems.push({
      itemId: menuItem.id,
      name: menuItem.name,
      price: Number(menuItem.price),
      qty,
      lineTotal
    });
  }

  const deliveryFee = Number(store.delivery_fee) || 0;
  const total = itemsTotal + deliveryFee;

  const orderPayload = {
    customer_name: String(customerName).trim(),
    phone: String(phone).trim(),
    address: String(address).trim(),
    store_id: store.id,
    items: detailedItems,
    items_total: itemsTotal,
    delivery_fee: deliveryFee,
    total,
    status: 'pending',
    payment_method: finalPaymentMethod,
    payment_ref: paymentRef ? String(paymentRef).trim() : null,
    lat: lat != null && lat !== '' ? Number(lat) : null,
    lng: lng != null && lng !== '' ? Number(lng) : null
  };

  const { data: createdOrder, error: insertErr } = await supabase
    .from('orders')
    .insert([orderPayload])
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

// جلب جميع الطلبات من قاعدة البيانات (للأدمن)
app.get('/api/orders', requireSupabase, requireAdmin, async (req, res) => {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .order('id', { ascending: false });

  if (error) {
    return res.status(500).json({ success: false, message: error.message });
  }

  res.json({ success: true, data });
});

// تحديث حالة الطلب في قاعدة البيانات (للأدمن)
app.patch('/api/orders/:id/status', requireSupabase, requireAdmin, async (req, res) => {
  const orderId = Number(req.params.id);
  const { status } = req.body || {};
  const allowedStatuses = ['pending', 'confirmed', 'preparing', 'on_the_way', 'delivered', 'cancelled'];

  if (!orderId || !allowedStatuses.includes(status)) {
    return res.status(400).json({ success: false, message: 'بيانات الحالة أو رقم الطلب غير صالحة' });
  }

  const { data, error } = await supabase
    .from('orders')
    .update({ status })
    .eq('id', orderId)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ success: false, message: error.message });
  }

  if (!data) {
    return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
  }

  res.json({
    success: true,
    message: 'تم تحديث حالة الطلب بنجاح',
    order: data
  });
});

// تعيين مندوب للطلب في قاعدة البيانات (للأدمن)
app.patch('/api/orders/:id/driver', requireSupabase, requireAdmin, async (req, res) => {
  const orderId = Number(req.params.id);
  const { driver } = req.body || {};

  if (!orderId || !driver) {
    return res.status(400).json({ success: false, message: 'بيانات المندوب أو الطلب غير مكتملة' });
  }

  const { data, error } = await supabase
    .from('orders')
    .update({ driver_name: driver })
    .eq('id', orderId)
    .select()
    .single();

  if (error) {
    return res.json({
      success: true,
      persistedInDb: false,
      message: 'تم تعيين المندوب (أضف عمود driver_name في جدول orders للحفظ الدائم في قاعدة البيانات)',
      driver
    });
  }

  if (!data) {
    return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
  }

  res.json({
    success: true,
    persistedInDb: true,
    message: 'تم تعيين المندوب بنجاح',
    order: data
  });
});

// تسجيل تصفية عهدة مندوب (للأدمن)
app.post('/api/drivers/settle', requireSupabase, requireAdmin, async (req, res) => {
  const { driver, amount } = req.body || {};
  const numericAmount = Number(amount);

  if (!driver || !numericAmount || numericAmount <= 0) {
    return res.status(400).json({ success: false, message: 'بيانات التصفية غير مكتملة' });
  }

  const { data, error } = await supabase
    .from('driver_settlements')
    .insert([
      {
        driver_name: driver,
        amount: numericAmount,
        settled_at: new Date().toISOString()
      }
    ])
    .select()
    .single();

  if (error) {
    return res.json({
      success: true,
      persistedInDb: false,
      message: `تم تسجيل تصفية عهدة ${driver} بمبلغ ${numericAmount} ج.م`
    });
  }

  res.status(201).json({
    success: true,
    persistedInDb: true,
    message: `تم تسجيل تصفية عهدة ${driver} بمبلغ ${numericAmount} ج.م`,
    settlement: data
  });
});

const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
  });
}

module.exports = app;
