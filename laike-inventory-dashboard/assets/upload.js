(function() {
  var state = {
    shipParsed: null,
    orderParsed: null,
    shipPreviewRows: [],
    orderPreviewRows: [],
    shipPreviewFileName: '',
    orderPreviewFileName: '',
    pendingType: null,
    priceVerifyRows: [],
    priceVerifyFileName: ''
  };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function(m) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m];
    });
  }
  function num(v) { return Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 }); }
  function money(v) { return Number(v || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmtDate(v) {
    if (!v) return '';
    if (v instanceof Date) {
      var y = String(v.getFullYear()), m = String(v.getMonth() + 1), d = String(v.getDate());
      return y + '/' + m + '/' + d;
    }
    var s = String(v).trim();
    // 尝试解析各种日期格式，统一输出 YYYY/M/D
    var d2 = new Date(s);
    if (!isNaN(d2.getTime())) {
      return d2.getFullYear() + '/' + (d2.getMonth() + 1) + '/' + d2.getDate();
    }
    // 已经是 YYYY/M/D 或 YYYY-MM-DD 格式的，统一为 YYYY/M/D
    s = s.replace(/-/g, '/');
    var parts = s.split('/');
    if (parts.length >= 3) {
      return parts[0] + '/' + parseInt(parts[1], 10) + '/' + parseInt(parts[2], 10);
    }
    return s;
  }
  function parseNumberLike(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var text = String(v == null ? '' : v).replace(/,/g, '').trim();
    if (!text) return 0;
    var n = Number(text);
    return isFinite(n) ? n : 0;
  }
  function loadScript(src, cb) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = function() { cb(null); };
    s.onerror = function() { cb(new Error('加载失败：' + src)); };
    document.head.appendChild(s);
  }
  function ensureXLSX(cb) {
    if (window.XLSX) { cb(null); return; }
    loadScript('./_shared/js/xlsx.full.min.js', function(localErr) {
      if (window.XLSX) { cb(null); return; }
      loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', function(cdnErr) {
        if (window.XLSX) cb(null);
        else cb(cdnErr || localErr || new Error('XLSX 解析依赖加载失败'));
      });
    });
  }
  /* 加载支持单元格样式的 xlsx-js-style（用于导出高亮），不覆盖原 XLSX（避免影响解析） */
  function ensureXLSXStyle(cb) {
    if (window.__XLSX_STYLE) { cb(window.__XLSX_STYLE); return; }
    var orig = window.XLSX;
    var s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.1/dist/xlsx.bundle.js';
    s.onload = function() {
      window.__XLSX_STYLE = window.XLSX;          /* 带样式支持 */
      if (orig) window.XLSX = orig;               /* 恢复原解析库 */
      cb(window.__XLSX_STYLE);
    };
    s.onerror = function() { cb(null); };          /* 加载失败则回退无样式导出 */
    document.head.appendChild(s);
  }
  var HIGHLIGHT_FILL = { patternType: 'solid', fgColor: { rgb: 'FFF3B0' } };
  var HIGHLIGHT_FONT = { bold: true, color: { rgb: 'B45309' } };
  var SHORTAGE_FILL = { patternType: 'solid', fgColor: { rgb: 'FECACA' } };
  function latestDate(existing, dates) {
    var all = [];
    if (existing) all.push(existing);
    (dates || []).forEach(function(d) { if (d) all.push(d); });
    all.sort();
    return all.length ? all[all.length - 1] : '';
  }
  function mergeDests(existing, dests) {
    var seen = {};
    var list = [];
    function add(v) {
      v = String(v || '').trim();
      if (!v || v.indexOf('等') >= 0) return;
      if (!seen[v]) {
        seen[v] = true;
        list.push(v);
      }
    }
    String(existing || '').split(/[、,，\s]+/).forEach(add);
    Object.keys(dests || {}).forEach(add);
    return list.length <= 4 ? list.join('、') : list.slice(0, 4).join('、') + '等' + list.length + '项';
  }

  function findCol(headers, keywords) {
    /* 先按 keyword 优先级扫（第一个 keyword 优先级最高），再按列顺序扫，避免列顺序盖过 keyword 优先级 */
    for (var j = 0; j < keywords.length; j++) {
      var kw = String(keywords[j] || '').trim().toLowerCase();
      for (var i = 0; i < headers.length; i++) {
        var h = String(headers[i] || '').trim().toLowerCase();
        if (h === kw) return i;
      }
    }
    for (var j = 0; j < keywords.length; j++) {
      var kw2 = String(keywords[j] || '').trim().toLowerCase();
      for (var i = 0; i < headers.length; i++) {
        var h2 = String(headers[i] || '').trim().toLowerCase();
        if (h2.indexOf(kw2) >= 0) return i;
      }
    }
    return -1;
  }

  function detectHeader(rows, detector, requiredKeys) {
    var best = null;
    var max = Math.min(rows.length, 20);
    for (var i = 0; i < max; i++) {
      var headers = (rows[i] || []).map(function(h) { return String(h || '').trim(); });
      var cols = detector(headers);
      var score = requiredKeys.reduce(function(sum, key) { return sum + (cols[key] !== -1 ? 1 : 0); }, 0);
      var current = { index: i, headers: headers, cols: cols, score: score };
      if (!best || current.score > best.score) best = current;
      if (score === requiredKeys.length) return current;
    }
    return best || { index: 0, headers: [], cols: {}, score: 0 };
  }

  function parseExcel(file, cb) {
    if (!file || !/\.(xlsx|xls)$/i.test(file.name || '')) {
      cb(new Error('请上传 .xls 或 .xlsx 格式的 Excel 文件'));
      return;
    }
    var reader = new FileReader();
    reader.onload = function(e) {
      ensureXLSX(function(loadErr) {
        if (loadErr) { cb(loadErr); return; }
        try {
          var wb = window.XLSX.read(e.target.result, { type: 'array', cellDates: true });
          var ws = wb.Sheets[wb.SheetNames[0]];
          var rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
          cb(null, rows);
        } catch (err) {
          cb(err);
        }
      });
    };
    reader.onerror = function() { cb(new Error('文件读取失败')); };
    reader.readAsArrayBuffer(file);
  }

  function detectShipCols(headers) {
    var cols = {};
    cols.orderNo = findCol(headers, ['订单号', '预订单IBOC号码', 'IBOC', '预订单', '销售订单号']);
    cols.id = findCol(headers, ['ID', 'ID号', '商品ID', '产品ID', '货品ID', '物料ID']);
    cols.sku = findCol(headers, ['SKU', 'SKU编码', 'GY号', '匹配型号', '型号', 'GY']);
    cols.shipQty = findCol(headers, ['实发数量', '本次已发货数量', '已发货数量', '本次发货数量', '发货数量', '出货数量', '发货']);
    if (cols.shipQty === -1) cols.shipQty = findCol(headers, ['数量']);
    cols.date = findCol(headers, ['日期']);
    cols.dest = findCol(headers, ['地名', '去向', '目的地']);
    cols.product = findCol(headers, ['产品名称', '货品名称', '出货品名', '品名', '货品']);
    cols.rowId = findCol(headers, ['行号', '序号', '行序']);
    return cols;
  }

  var ORDER_CATEGORIES = ['润滑油', '制动液', '空调套装', '防冻液', '柴机油'];

  /* 品类候选 = 内置品类 + 文件里实际出现的品类，保证表里写什么就能原样识别 */
  function collectCategories(rows) {
    var seen = {};
    var list = [];
    ORDER_CATEGORIES.forEach(function(c) { if (!seen[c]) { seen[c] = 1; list.push(c); } });
    (rows || []).forEach(function(r) {
      var c = String((r && r.品类) || '').trim();
      if (c && !seen[c]) { seen[c] = 1; list.push(c); }
    });
    return list;
  }

  function detectOrderCols(headers) {
    var cols = {};
    cols.orderNo = findCol(headers, ['订单号', '销售订单号', 'IBOC', '预订单']);
    cols.orderDate = findCol(headers, ['订单日期', '下单日期', '日期', '制单日期']);
    cols.id = findCol(headers, ['ID', 'ID号', '商品ID', '产品ID', '货品ID', '物料ID']);
    cols.model = findCol(headers, ['型号', 'SKU', 'SKU编码', 'GY号', 'GY', '匹配型号']);
    cols.product = findCol(headers, ['品名', '产品名称', '产品名称及型号', '货品名称', '货品', '产品']);
    cols.qty = findCol(headers, ['数量', '订货数量', '订单数量', '本次订单数量']);
    cols.unitPrice = findCol(headers, ['成本', '单价', '含税运单价', '含税单价', '无税单价', '不含税单价', '价格', '标准单价', '含税单价(元)', '不含税单价(元)', '单价(元)', '含税单价（元）', '不含税单价（元）', '单价（元）', '含税运单价(元)']);
    cols.totalAmount = findCol(headers, ['工厂总额', '总金额', '金额', '总价', '合计金额', '订单金额', '含税总金额', '含税金额', '总金额(元)', '金额(元)', '价税合计', '价税合计金额']);
    cols.category = findCol(headers, ['品类', '类别']);
    cols.customer = findCol(headers, ['客户']);
    cols.entity = findCol(headers, ['抬头']);
    cols.factory = findCol(headers, ['工厂']);
    cols.unit = findCol(headers, ['单位']);
    return cols;
  }

  function trimOrderNoSuffix(orderNo) {
    var s = String(orderNo || '').trim();
    // 去掉末尾的 -1, -2 等子订单后缀，只保留主订单号
    return s.replace(/-\d+$/, '');
  }

  /* 统一行唯一键：优先用 ID 号识别；没有 ID 的旧数据回退到 GY/SKU 型号 */
  function rowKey(r) {
    var id = String(r && r.ID || '').trim();
    if (id) return String(r.品类 || '') + '|' + String(r.订单号 || '') + '|ID:' + id;
    return String(r && r.品类 || '') + '|' + String(r && r.订单号 || '') + '|SKU:' + String(r && r.SKU编码 || '');
  }

  function extractLabelValue(rows, label) {
    for (var i = 0; i < Math.min(rows.length, 15); i++) {
      var r = rows[i];
      if (!r) continue;
      for (var j = 0; j < r.length; j++) {
        var cell = String(r[j] || '').trim();
        if (cell === label || cell === label + '：' || cell === label + ':') {
          if (r[j + 1]) return String(r[j + 1]).trim();
        }
      }
    }
    return '';
  }

  function handleShipFile(file) {
    state.pendingType = 'shipment';
    parseExcel(file, function(err, rows) {
      if (err) { showPreview('error', '出货表解析失败：' + err.message); return; }
      if (rows.length < 2) { showPreview('error', '出货表没有数据行'); return; }
      var detected = detectHeader(rows, detectShipCols, ['orderNo', 'sku', 'shipQty']);
      var headers = detected.headers;
      var cols = detected.cols;
      var missing = [];
      if (cols.id === -1 && cols.sku === -1) missing.push('ID号或型号(GY号)');
      if (cols.shipQty === -1) missing.push('发货数量');
      if (missing.length) {
        showPreview('error', '出货表缺少必要列：' + missing.join('、') + '。检测到的表头：' + headers.join('、') + '。提示：订单号(IBOC)为可选列，缺失时将按ID/型号自动匹配（先进先出）。');
        return;
      }
      var parsed = [];
      for (var i = detected.index + 1; i < rows.length; i++) {
        var r = rows[i];
        if (!r || r.length === 0) continue;
        var orderNo = String(r[cols.orderNo] || '').trim();
        var idNo = cols.id >= 0 ? String(r[cols.id] || '').trim() : '';
        var sku = String(r[cols.sku] || '').trim();
        var qty = parseNumberLike(r[cols.shipQty]);
        if (!orderNo && !idNo && !sku && !qty) continue;
        parsed.push({
          ID: idNo,
          订单号: orderNo,
          SKU编码: sku,
          发货数量: qty,
          发货日期: cols.date >= 0 ? fmtDate(r[cols.date]) : '',
          地名: cols.dest >= 0 ? String(r[cols.dest] || '').trim() : '',
          货品名称: cols.product >= 0 ? String(r[cols.product] || '').trim() : '',
          行号: i + 1
        });
      }
      state.shipParsed = parsed;
      state.shipPreviewFileName = file.name;
      /* 保留原始表格行与列映射，导出时复用原出库单格式 */
      state.shipRawRows = rows;
      state.shipHeaderIndex = detected.index;
      state.shipHeaders = detected.headers;
      state.shipCols = cols;
      matchAndPreviewShipments(parsed, file.name);
    });
  }

  function matchAndPreviewShipments(parsed, fileName) {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) data = { rows: [] };
    /* 构建产品名称→GY号映射表（当出库单SKU列为公式无法读取时，通过货品名称反推） */
    var nameToSku = {};
    data.rows.forEach(function(r) {
      if (r.产品名称 && r.SKU编码) {
        var name = String(r.产品名称).trim();
        if (!nameToSku[name]) nameToSku[name] = r.SKU编码;
      }
    });
    /* 同时构建去掉GTE-前缀的映射，提高匹配率 */
    var nameToSkuNoPrefix = {};
    Object.keys(nameToSku).forEach(function(name) {
      var stripped = name.replace(/^GTE[-—]/i, '').trim();
      if (stripped && !nameToSkuNoPrefix[stripped]) nameToSkuNoPrefix[stripped] = nameToSku[name];
    });
    /* 记录每个库存行的本次已分配扣减量（FIFO跨行分配时累计） */
    var fifoAllocated = {};
    state.shipPreviewRows = [];
    parsed.forEach(function(s) {
      var item = {
        ID: s.ID,
        订单号: s.订单号,
        SKU编码: s.SKU编码,
        产品名称: s.货品名称,
        发货数量: s.发货数量,
        发货日期: s.发货日期,
        地名: s.地名,
        行号: s.行号,
        fifoAllocations: []  /* FIFO分配明细：[{index, 订单号, 分配数量, 分配前剩余, 分配后剩余}] */
      };
      /* 如果SKU为空但产品名称有值，尝试从库存数据中反推GY号 */
      if ((!item.SKU编码 || String(item.SKU编码).indexOf('VLOOKUP') >= 0 || String(item.SKU编码).indexOf('=') === 0) && item.产品名称) {
        var name = String(item.产品名称).trim();
        if (nameToSku[name]) {
          item.SKU编码 = nameToSku[name];
          item.GY反推 = true;
        } else {
          /* 去掉GTE-前缀后再匹配 */
          var stripped = name.replace(/^GTE[-—]/i, '').trim();
          if (nameToSkuNoPrefix[stripped]) {
            item.SKU编码 = nameToSkuNoPrefix[stripped];
            item.GY反推 = true;
          } else if (nameToSku[stripped]) {
            item.SKU编码 = nameToSku[stripped];
            item.GY反推 = true;
          }
        }
      }
      calcShipmentPreviewRowFIFO(item, data, fifoAllocated);
      state.shipPreviewRows.push(item);
    });
    state.shipPreviewFileName = fileName;
    renderShipPreview();
  }

  function findDashboardRowIndex(orderNo, idNo, sku) {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) return -1;
    for (var i = 0; i < data.rows.length; i++) {
      var r = data.rows[i];
      if (String(r.订单号) !== String(orderNo)) continue;
      var rid = String(r.ID || '').trim();
      if (idNo) {
        if (rid && rid === String(idNo)) return i;
        /* 订单行没有ID时，退回到 GY 型号匹配 */
        if (!rid && sku && String(r.SKU编码) === String(sku)) return i;
      } else if (String(r.SKU编码) === String(sku)) {
        return i;
      }
    }
    return -1;
  }

  /* 按ID（无ID时按GY型号）匹配所有有剩余库存的行，返回按订单号排序的索引数组（先进先出） */
  function findFIFORowsByKey(idNo, sku, data, fifoAllocated) {
    var result = [];
    for (var i = 0; i < data.rows.length; i++) {
      var r = data.rows[i];
      var rid = String(r.ID || '').trim();
      var same = idNo ? (rid ? rid === String(idNo) : String(r.SKU编码) === String(sku)) : (String(r.SKU编码) === String(sku));
      if (!same) continue;
      var remain = Number(r.工厂剩余数量 || 0) - (fifoAllocated[i] || 0);
      if (remain > 0) result.push(i);
    }
    /* 按订单号排序（先进先出：订单号小的排前面） */
    result.sort(function(a, b) {
      var oa = String(data.rows[a].订单号 || '');
      var ob = String(data.rows[b].订单号 || '');
      return oa < ob ? -1 : oa > ob ? 1 : a - b;
    });
    return result;
  }

  function calcShipmentPreviewRowFIFO(item, data, fifoAllocated) {
    var qty = parseNumberLike(item.发货数量);
    item.发货数量 = qty;
    item.matched = false;
    item.产品名称 = item.产品名称 || '';
    item.fifoAllocations = [];

    /* 1. 先尝试订单号+ID（无ID时退回订单号+GY型号）精确匹配 */
    var idx = findDashboardRowIndex(item.订单号, item.ID, item.SKU编码);
    if (idx >= 0) {
      var base = data.rows[idx];
      var allocated = fifoAllocated[idx] || 0;
      var remain = Number(base.工厂剩余数量 || 0) - allocated;
      var firstAlloc = Math.min(remain, qty);
      fifoAllocated[idx] = allocated + firstAlloc;
      item.fifoAllocations.push({ index: idx, 订单号: base.订单号, 分配数量: firstAlloc, 分配前剩余: remain, 分配后剩余: remain - firstAlloc });
      item.产品名称 = item.产品名称 || base.产品名称 || '';
      var remainQty = qty - firstAlloc;
      /* 剩余量继续按 ID FIFO 跨单扣（精确匹配的订单不够扣时自动延伸到同 ID 的其他订单） */
      if (remainQty > 0 && (item.ID || item.SKU编码)) {
        var fifoRows = findFIFORowsByKey(item.ID, item.SKU编码, data, fifoAllocated);
        for (var k = 0; k < fifoRows.length && remainQty > 0; k++) {
          var ri = fifoRows[k];
          if (ri === idx) continue;  /* 跳过已处理的精确匹配行 */
          var row2 = data.rows[ri];
          var alreadyAlloc2 = fifoAllocated[ri] || 0;
          var avail2 = Number(row2.工厂剩余数量 || 0) - alreadyAlloc2;
          if (avail2 <= 0) continue;
          var alloc2 = Math.min(avail2, remainQty);
          fifoAllocated[ri] = alreadyAlloc2 + alloc2;
          item.fifoAllocations.push({ index: ri, 订单号: row2.订单号, 分配数量: alloc2, 分配前剩余: avail2, 分配后剩余: avail2 - alloc2 });
          remainQty -= alloc2;
        }
      }
      var totalAfterMatch = item.fifoAllocations.reduce(function(s, a) { return s + a.分配后剩余; }, 0);
      item.原剩余库存 = item.fifoAllocations.reduce(function(s, a) { return s + a.分配前剩余; }, 0);
      item.扣减后剩余库存 = totalAfterMatch;
      item.未分配数量 = remainQty;
      item.matched = true;
      item.匹配模式 = item.fifoAllocations.length > 1 ? ('精确匹配+FIFO跨' + item.fifoAllocations.length + '单') : '精确匹配';
      return item;
    }

    /* 2. 订单号不匹配或无订单号 → 按ID（无ID则按GY型号）走FIFO */
    if (!item.ID && !item.SKU编码) return item;  /* 既无ID又无型号，无法匹配 */

    var fifoRows = findFIFORowsByKey(item.ID, item.SKU编码, data, fifoAllocated);
    if (fifoRows.length === 0) return item;  /* 无可用库存 */

    var remainingQty = qty;
    var allAllocations = [];
    for (var k = 0; k < fifoRows.length && remainingQty > 0; k++) {
      var ri = fifoRows[k];
      var row = data.rows[ri];
      var alreadyAllocated = fifoAllocated[ri] || 0;
      var avail = Number(row.工厂剩余数量 || 0) - alreadyAllocated;
      if (avail <= 0) continue;
      var allocQty = Math.min(avail, remainingQty);
      fifoAllocated[ri] = alreadyAllocated + allocQty;
      allAllocations.push({ index: ri, 订单号: row.订单号, 分配数量: allocQty, 分配前剩余: avail, 分配后剩余: avail - allocQty });
      remainingQty -= allocQty;
    }

    if (allAllocations.length > 0) {
      item.matched = true;
      item.匹配模式 = allAllocations.length > 1 ? 'FIFO跨' + allAllocations.length + '单' : 'FIFO匹配';
      item.产品名称 = item.产品名称 || data.rows[allAllocations[0].index].产品名称 || '';
      item.fifoAllocations = allAllocations;
      /* 预览显示：总扣减后剩余 = 所有分配行扣减后剩余之和 */
      var totalAfter = allAllocations.reduce(function(s, a) { return s + a.分配后剩余; }, 0);
      item.原剩余库存 = allAllocations.reduce(function(s, a) { return s + a.分配前剩余; }, 0);
      item.扣减后剩余库存 = totalAfter;
      item.未分配数量 = remainingQty;  /* 库存不足时的剩余部分 */
    } else {
      item.未分配数量 = qty;
    }
    return item;
  }

  function renderShipPreview() {
    var rows = state.shipPreviewRows || [];
    var matchedCount = rows.filter(function(r) { return r.matched; }).length;
    var unmatchedCount = rows.length - matchedCount;
    var fifoCount = rows.filter(function(r) { return r.matched && r.匹配模式 && r.匹配模式.indexOf('FIFO') >= 0; }).length;
    var shortageCount = rows.filter(function(r) { return r.matched && r.未分配数量 && r.未分配数量 > 0; }).length;
    var html = '<div class="preview-header">' +
      '<h3>出货表智能识别结果</h3>' +
      '<p>文件：<strong>' + esc(state.shipPreviewFileName) + '</strong>；共识别 <strong>' + rows.length + '</strong> 行，匹配 <strong>' + matchedCount + '</strong> 行，未匹配 <strong>' + unmatchedCount + '</strong> 行。';
    if (fifoCount > 0) html += ' 其中 <strong style="color:var(--accent-dark)">' + fifoCount + '</strong> 行为FIFO自动匹配。';
    html += '确认提交前不会修改任何库存数据。</p>' +
      '</div>';
    if (shortageCount) {
      html += '<p class="neg" style="margin:10px 0 0;font-weight:700">提醒：有 <strong>' + shortageCount + '</strong> 行库存不足以完全扣减，超出的部分将标记为未分配。</p>';
    }
    if (rows.length) {
      html += '<div class="table-wrap" style="max-height:420px"><table><thead><tr>' +
        '<th>订单号(出库单)</th><th>匹配订单号</th><th>ID号</th><th>GY号 / SKU</th><th>产品名称</th><th>本次发货数量</th><th>匹配模式</th><th>FIFO分配明细</th><th>扣减后剩余</th><th>状态</th><th>操作</th>' +
        '</tr></thead><tbody>';
      rows.forEach(function(r, i) {
        var remainText = r.matched ? num(r.扣减后剩余库存) : '未匹配';
        var remainCls = r.matched && r.扣减后剩余库存 < 0 ? ' neg' : '';
        var modeText = r.matched ? (r.匹配模式 || '已匹配') : '未匹配';
        var modeCls = r.matched ? (r.匹配模式 && r.匹配模式.indexOf('FIFO') >= 0 ? 'warn' : 'ok') : 'bad';
        /* FIFO分配明细 */
        var fifoText = '';
        if (r.fifoAllocations && r.fifoAllocations.length > 0) {
          fifoText = r.fifoAllocations.map(function(a) {
            return esc(a.订单号) + ': ' + num(a.分配数量) + '个 (剩余' + num(a.分配后剩余) + ')';
          }).join('<br>');
          if (r.未分配数量 && r.未分配数量 > 0) {
            fifoText += '<br><span class="neg">库存不足，未分配' + num(r.未分配数量) + '个</span>';
          }
        }
        var matchedOrderText = (r.matched && r.fifoAllocations && r.fifoAllocations.length)
          ? r.fifoAllocations.map(function(a) { return esc(a.订单号) + (a.分配数量 != null ? ' ×' + num(a.分配数量) : ''); }).join('<br>')
          : (r.matched ? esc(r.订单号 || '') : '<span class="neg">未匹配</span>');
        html += '<tr>' +
          '<td><input class="preview-input mono" data-ship-field="订单号" data-ship-index="' + i + '" value="' + esc(r.订单号) + '" placeholder="(空则FIFO自动匹配)"></td>' +
          '<td class="mono" style="font-size:12px;line-height:1.6">' + matchedOrderText + '</td>' +
          '<td><input class="preview-input mono" data-ship-field="ID" data-ship-index="' + i + '" value="' + esc(r.ID) + '"></td>' +
          '<td><input class="preview-input mono" data-ship-field="SKU编码" data-ship-index="' + i + '" value="' + esc(r.SKU编码) + '"></td>' +
          '<td><input class="preview-input" data-ship-field="产品名称" data-ship-index="' + i + '" value="' + esc(r.产品名称) + '"></td>' +
          '<td><input class="preview-input num" type="number" min="0" step="1" data-ship-field="发货数量" data-ship-index="' + i + '" value="' + esc(r.发货数量) + '"></td>' +
          '<td><span class="pill ' + modeCls + '">' + esc(modeText) + '</span></td>' +
          '<td style="font-size:12px;line-height:1.6">' + fifoText + '</td>' +
          '<td class="num' + remainCls + '">' + remainText + '</td>' +
          '<td>' + (r.matched ? '<span class="pill ok">已匹配</span>' : '<span class="pill bad">未匹配</span>') + '</td>' +
          '<td><button type="button" class="preview-delete-btn" data-ship-delete="' + i + '">删除</button></td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    } else {
      html += '<p>当前预览没有可提交的出货行。</p>';
    }
    html += '<div class="update-bar">' +
      '<button class="btn-primary" id="applyShipBtn"' + (matchedCount ? '' : ' disabled') + '>确认提交扣减</button>' +
      '<button class="btn-primary" id="exportMatchBtn" style="background:var(--accent-dark);border-color:var(--accent-dark)"' + (matchedCount ? '' : ' disabled') + '>导出匹配结果到Excel</button>' +
      '<button id="cancelUpdateBtn">取消</button>' +
      '<span class="hint">订单号为空时自动FIFO匹配；可先修改或删除错误行；确认提交后才会更新库存；导出结果保留原表格式、B列填订单号，库存不足需跨单时自动拆行并高亮★拆单</span>' +
      '</div>';
    showPreview('ok', html);
    document.getElementById('applyShipBtn').addEventListener('click', function() { applyShipmentUpdate(); });
    var exportBtn = document.getElementById('exportMatchBtn');
    if (exportBtn) exportBtn.addEventListener('click', function() { exportShipMatchResult(); });
    document.getElementById('cancelUpdateBtn').addEventListener('click', clearPreview);
    bindShipPreviewEvents();
  }

  /* ====== 共享导出函数：保留原出库单格式，B列填订单号，FIFO拆单插入行+高亮，附SKU剩余表 ====== */
  /* exportCtx: { rawRows, headers, headerIndex, cols, previewRows, fileName } */
  window.LAIKE_SHIP_EXPORT = function(exportCtx, dashboardData) {
    var rawRows = exportCtx.rawRows;
    var headers = exportCtx.headers || [];
    var headerIdx = exportCtx.headerIndex != null ? exportCtx.headerIndex : 0;
    var cols = exportCtx.cols || {};
    var previewRows = exportCtx.previewRows || [];
    var fileName = exportCtx.fileName || '出货表';
    var orderNoCol = cols.orderNo >= 0 ? cols.orderNo : 1;   /* B列（默认第2列） */
    var shipQtyCol = cols.shipQty;     /* 发货数量列 */
    var qtyCol = headers.length ? findCol(headers, ['数量']) : -1;
    var skuCol = cols.sku;              /* H列 */
    var productCol = cols.product;

    var previewByRowNo = {};
    previewRows.forEach(function(r) { if (r.行号) previewByRowNo[r.行号] = r; });

    return new Promise(function(resolve) {
      ensureXLSX(function(err) {
        if (err) { alert('XLSX库加载失败，无法导出'); resolve(false); return; }
        ensureXLSXStyle(function(STYLE_LIB) {
          doExport(STYLE_LIB, !!STYLE_LIB, resolve);
        });
      });
    });

    function doExport(STYLE_LIB, hasStyle, resolve) {
      var XLSX_LIB = STYLE_LIB || window.XLSX;
      /* ====== Sheet1: 原出库单（保留全部行与列，仅B列填订单号、H列填GY，拆单时插入行+高亮） ====== */
      var aoa = [];
      /* 按原表最大列数输出，保证导出模版与上传的出库单完全一致 */
      var rawMax = 0;
      if (rawRows) rawRows.forEach(function(r) { if (r && r.length > rawMax) rawMax = r.length; });
      var colCount = Math.max(15, rawMax);
      var DEFAULT_HDR = ['预订单号&型号', '预订单IBOC号码', '我司抬头', '日期', '货品名称', '工厂发货抬头', '我司抬头', '匹配型号', '规格', '地名', '收件人信息', '单位', '数量', '辅助数量', '发货数量'];
      if (rawRows && rawRows[headerIdx]) {
        /* 表头之前若有标题行，原样保留 */
        for (var pi = 0; pi < headerIdx; pi++) {
          var pre = (rawRows[pi] || []).slice();
          while (pre.length < colCount) pre.push('');
          aoa.push(pre);
        }
        var hdr = rawRows[headerIdx].slice();
        while (hdr.length < colCount) hdr.push('');
        aoa.push(hdr);
      } else {
        aoa.push(DEFAULT_HDR.slice());
      }
      var highlightRows = [];

      if (rawRows && rawRows.length > headerIdx + 1) {
        /* 计算上月标记：例如 2026-12 上传时 → "26年11月出库" */
        var _now = new Date();
        var _lm = new Date(_now.getFullYear(), _now.getMonth() - 1, 1);
        var lastMonthTag = String(_lm.getFullYear()).slice(-2) + '年' + String(_lm.getMonth() + 1) + '月出库';
        var remarkColIdx = 18;  /* S 列（A=0 ... S=18） */
        for (var ri = headerIdx + 1; ri < rawRows.length; ri++) {
          var rawRow = (rawRows[ri] || []).slice();
          if (!rawRow.length) continue;
          var hasContent = false;
          for (var ci = 0; ci < rawRow.length; ci++) { if (String(rawRow[ci] || '').trim()) { hasContent = true; break; } }
          if (!hasContent) continue;
          var rowNo = ri + 1;
          var pv = previewByRowNo[rowNo];
          /* 原始 B 列订单号是否为空（空 = FIFO 自动匹配） */
          var origOrderNo = String(rawRow[orderNoCol] || '').trim();
          var fifoAutoMatched = !origOrderNo && pv && pv.matched && pv.fifoAllocations && pv.fifoAllocations.length > 0;
          var skuNotMaterial = !(pv && pv.SKU编码 && /物料/i.test(pv.SKU编码)) && !(/物料/i.test(String(rawRow[productCol >= 0 ? productCol : 4] || '')));
          /* 确保 rawRow 长度足够 */
          while (rawRow.length < colCount) rawRow.push('');

          if (pv && pv.matched && pv.fifoAllocations && pv.fifoAllocations.length > 0) {
            var allocs = pv.fifoAllocations;
            var fifoRemark = fifoAutoMatched && skuNotMaterial ? lastMonthTag : '';
            if (allocs.length === 1) {
              /* 单订单：原行不动，只填B和H */
              if (orderNoCol >= 0) rawRow[orderNoCol] = allocs[0].订单号;
              if (skuCol >= 0) rawRow[skuCol] = pv.SKU编码 || '';
              if (fifoRemark) rawRow[remarkColIdx] = fifoRemark;
              aoa.push(rawRow);
            } else {
              /* FIFO跨多单：原行填第一单（数量改为第一单分配量），后续单各插入一行+高亮 */
              var first = allocs[0];
              if (orderNoCol >= 0) rawRow[orderNoCol] = first.订单号;
              if (skuCol >= 0) rawRow[skuCol] = pv.SKU编码 || '';
              if (qtyCol >= 0) rawRow[qtyCol] = first.分配数量;
              if (shipQtyCol >= 0 && shipQtyCol !== qtyCol) rawRow[shipQtyCol] = first.分配数量;
              if (fifoRemark) rawRow[remarkColIdx] = fifoRemark;
              aoa.push(rawRow);
              /* 插入后续订单行 */
              for (var ai = 1; ai < allocs.length; ai++) {
                var insRow = rawRow.slice();
                if (orderNoCol >= 0) insRow[orderNoCol] = allocs[ai].订单号;
                if (qtyCol >= 0) insRow[qtyCol] = allocs[ai].分配数量;
                if (shipQtyCol >= 0 && shipQtyCol !== qtyCol) insRow[shipQtyCol] = allocs[ai].分配数量;
                if (fifoRemark) insRow[remarkColIdx] = fifoRemark;
                aoa.push(insRow);
                highlightRows.push(aoa.length - 1);
              }
            }
          } else {
            /* 未匹配：保留原行，H列如能反推GY则填入，否则清除公式文本 */
            if (pv && pv.SKU编码 && skuCol >= 0) {
              rawRow[skuCol] = pv.SKU编码;
            } else if (skuCol >= 0 && rawRow[skuCol] && /vlookup|^=/i.test(String(rawRow[skuCol]))) {
              rawRow[skuCol] = '';
            }
            aoa.push(rawRow);
          }
        }
      } else {
        /* 退路：无原始行，用预览行生成 */
        previewRows.forEach(function(r) {
          var allocs = (r.fifoAllocations && r.fifoAllocations.length > 0) ? r.fifoAllocations : [];
          var mk = function(orderNo, qty) {
            var row = ['', orderNo || '', '', r.发货日期 || '', r.产品名称 || '', '', '', r.SKU编码 || '', '', r.地名 || '', '', '', qty, '', qty];
            while (row.length < colCount) row.push('');
            return row;
          };
          if (allocs.length <= 1) {
            var o = allocs[0] ? allocs[0].订单号 : (r.订单号 || '');
            var q = allocs[0] ? allocs[0].分配数量 : (r.发货数量 || 0);
            aoa.push(mk(o, q));
          } else {
            allocs.forEach(function(a, ai) {
              aoa.push(mk(a.订单号, a.分配数量));
              if (ai > 0) highlightRows.push(aoa.length - 1);
            });
          }
        });
      }

      var ws = XLSX_LIB.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [];
      for (var w = 0; w < colCount; w++) ws['!cols'].push({ wch: (w === 4 ? 40 : w === 1 ? 22 : w === 7 ? 14 : 12) });

      if (hasStyle) {
        highlightRows.forEach(function(r) {
          for (var c = 0; c < colCount; c++) {
            var ref = XLSX_LIB.utils.encode_cell({ r: r, c: c });
            if (!ws[ref]) ws[ref] = { t: 's', v: '' };
            ws[ref].s = { fill: HIGHLIGHT_FILL, font: HIGHLIGHT_FONT };
          }
        });
      }

      var wb = XLSX_LIB.utils.book_new();
      XLSX_LIB.utils.book_append_sheet(wb, ws, '出库单');

      /* ====== Sheet2: SKU剩余数量 ====== */
      var skuMap = {};
      var skuOrder = [];
      if (dashboardData && dashboardData.rows) {
        dashboardData.rows.forEach(function(r) {
          var sku = String(r.SKU编码 || '').trim();
          if (!sku) return;
          if (!skuMap[sku]) { skuMap[sku] = { 品类: r.品类 || '', 产品名称: r.产品名称 || '', 总订单: 0, 已发货: 0, 剩余: 0, 订单行数: 0 }; skuOrder.push(sku); }
          skuMap[sku].总订单 += Number(r.工厂总订单 || 0);
          skuMap[sku].已发货 += Number(r.已发货数量 || 0);
          skuMap[sku].剩余 += Number(r.工厂剩余数量 || 0);
          skuMap[sku].订单行数 += 1;
        });
      }
      var skuData = [['品类', 'SKU编码', '产品名称', '工厂总订单', '已发货数量', '工厂剩余数量', '订单行数']];
      skuOrder.forEach(function(sku) {
        var m = skuMap[sku];
        skuData.push([m.品类, sku, m.产品名称, m.总订单, m.已发货, m.剩余, m.订单行数]);
      });
      var ws2 = XLSX_LIB.utils.aoa_to_sheet(skuData);
      ws2['!cols'] = [{ wch: 10 }, { wch: 14 }, { wch: 40 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 10 }];
      /* 剩余为0的行红色标注 */
      if (hasStyle) {
        for (var sr = 1; sr < skuData.length; sr++) {
          if (Number(skuData[sr][5]) <= 0) {
            for (var sc = 0; sc < 7; sc++) {
              var sref = XLSX_LIB.utils.encode_cell({ r: sr, c: sc });
              if (!ws2[sref]) ws2[sref] = { t: 's', v: '' };
              ws2[sref].s = { fill: SHORTAGE_FILL, font: { bold: true, color: { rgb: 'B91C1C' } } };
            }
          }
        }
      }
      XLSX_LIB.utils.book_append_sheet(wb, ws2, 'SKU剩余数量');

      var outName = '出库匹配_' + fileName.replace(/\.xlsx?$/i, '') + '_' + new Date().toISOString().slice(0, 10) + '.xlsx';
      XLSX_LIB.writeFile(wb, outName);
      resolve(true);
    }
  };

  function exportShipMatchResult() {
    var rows = state.shipPreviewRows || [];
    if (!rows.length) { alert('无可导出的匹配结果，请先上传出货表'); return; }
    window.LAIKE_SHIP_EXPORT({
      rawRows: state.shipRawRows,
      headers: state.shipHeaders,
      headerIndex: state.shipHeaderIndex,
      cols: state.shipCols,
      previewRows: rows,
      fileName: state.shipPreviewFileName || '出货表'
    }, window.LAIKE_DASHBOARD_DATA);
  }

  function recomputeFIFOPreview() {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) data = { rows: [] };
    var fifoAllocated = {};
    var parsed = state.shipPreviewRows.map(function(r) {
      return { 订单号: r.订单号, SKU编码: r.SKU编码, 货品名称: r.产品名称, 发货数量: r.发货数量, 发货日期: r.发货日期, 地名: r.地名, 行号: r.行号 };
    });
    state.shipPreviewRows = [];
    parsed.forEach(function(s) {
      var item = { 订单号: s.订单号, SKU编码: s.SKU编码, 产品名称: s.货品名称, 发货数量: s.发货数量, 发货日期: s.发货日期, 地名: s.地名, 行号: s.行号, fifoAllocations: [] };
      calcShipmentPreviewRowFIFO(item, data, fifoAllocated);
      state.shipPreviewRows.push(item);
    });
  }

  function bindShipPreviewEvents() {
    var el = activePreviewEl();
    el.querySelectorAll('[data-ship-field]').forEach(function(input) {
      input.addEventListener('change', function() {
        var idx = parseInt(input.getAttribute('data-ship-index'), 10);
        var field = input.getAttribute('data-ship-field');
        if (!state.shipPreviewRows[idx]) return;
        state.shipPreviewRows[idx][field] = field === '发货数量' ? parseNumberLike(input.value) : input.value.trim();
        recomputeFIFOPreview();
        renderShipPreview();
      });
    });
    el.querySelectorAll('[data-ship-delete]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var idx = parseInt(btn.getAttribute('data-ship-delete'), 10);
        state.shipPreviewRows.splice(idx, 1);
        recomputeFIFOPreview();
        renderShipPreview();
      });
    });
  }

  function applyShipmentUpdate() {
    var data = window.LAIKE_DASHBOARD_DATA;
    var previewRows = state.shipPreviewRows || [];
    if (!previewRows.length) return;
    var unmatched = [];
    var matched = {};
    var confirmedFlow = [];
    previewRows.forEach(function(s) {
      if (s.matched && s.发货数量 > 0 && s.fifoAllocations && s.fifoAllocations.length > 0) {
        s.fifoAllocations.forEach(function(a) {
          var idx = a.index;
          if (!matched[idx]) matched[idx] = { qty: 0, dates: [], dests: {}, count: 0 };
          matched[idx].qty += a.分配数量;
          matched[idx].count++;
          if (s.发货日期) matched[idx].dates.push(s.发货日期);
          if (s.地名) matched[idx].dests[s.地名] = true;
          confirmedFlow.push({
            提交时间: new Date().toISOString(),
            订单号: a.订单号,
            SKU编码: s.SKU编码,
            产品名称: s.产品名称,
            本次发货数量: a.分配数量,
            扣减后剩余库存: a.分配后剩余,
            来源文件: state.shipPreviewFileName || state.shipFileName || '用户上传出货表',
            匹配模式: s.匹配模式 || '精确匹配'
          });
        });
        if (s.未分配数量 && s.未分配数量 > 0) {
          unmatched.push({
            发货日期: s.发货日期,
            订单号: s.订单号 || '(FIFO库存不足)',
            SKU编码: s.SKU编码,
            货品名称: s.产品名称,
            地名: s.地名,
            发货数量: s.未分配数量,
            出货表行号: s.行号
          });
        }
      } else {
        unmatched.push({
          发货日期: s.发货日期,
          订单号: s.订单号,
          SKU编码: s.SKU编码,
          货品名称: s.产品名称,
          地名: s.地名,
          发货数量: s.发货数量,
          出货表行号: s.行号
        });
      }
    });
    Object.keys(matched).forEach(function(idx) {
      var row = data.rows[parseInt(idx)];
      var m = matched[idx];
      row.已发货数量 = Number(row.已发货数量 || 0) + m.qty;
      row.出货次数 = Number(row.出货次数 || 0) + m.count;
      row.最晚发货 = latestDate(row.最晚发货, m.dates);
      row.出货去向 = mergeDests(row.出货去向, m.dests);
    });
    data.unmatched = (data.unmatched || []).concat(unmatched);
    data.shipments = Array.isArray(data.shipments) ? data.shipments.concat(confirmedFlow) : confirmedFlow;
    /* 保存本次上传的原始出库单+匹配结果，供后续导出（仅保留最近一次，不累积历史） */
    data.lastShipmentExport = {
      fileName: state.shipPreviewFileName || state.shipFileName || '出货表',
      submittedAt: new Date().toISOString(),
      rawRows: state.shipRawRows || null,
      headers: state.shipHeaders || null,
      headerIndex: state.shipHeaderIndex != null ? state.shipHeaderIndex : 0,
      cols: state.shipCols || null,
      previewRows: previewRows.map(function(r) {
        return {
          行号: r.行号, 订单号: r.订单号, SKU编码: r.SKU编码, 产品名称: r.产品名称,
          发货数量: r.发货数量, 发货日期: r.发货日期, 地名: r.地名,
          matched: r.matched, 匹配模式: r.匹配模式, 未分配数量: r.未分配数量,
          fifoAllocations: r.fifoAllocations ? r.fifoAllocations.map(function(a) {
            return { index: a.index, 订单号: a.订单号, 分配数量: a.分配数量, 分配前剩余: a.分配前剩余, 分配后剩余: a.分配后剩余 };
          }) : []
        };
      })
    };
    data.meta.shipSource = state.shipFileName || '用户上传出货表';
    data.meta.shipRows = Number(data.meta.shipRows || 0) + previewRows.length;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    var saved = window.LAIKE_STORAGE && window.LAIKE_STORAGE.save && window.LAIKE_STORAGE.save(false);
    window.LAIKE_APP.refresh();
    clearPreview();
    state.shipPreviewRows = [];
    showPreview('success', '<div class="preview-header"><h3>扣减完成，待一键保存</h3><p>已按确认预览执行出货扣减，并记录本次发货流水。工厂总订单 <strong>' + num(data.summary.工厂总订单) + '</strong>，已发货 <strong>' + num(data.summary.已发货数量) + '</strong>，工厂剩余 <strong>' + num(data.summary.工厂剩余数量) + '</strong>。' + (saved ? '当前浏览器已暂存，请点击下方“一键保存”。' : '注意：本地暂存失败，请不要关闭页面，先联系处理。') + '</p></div>');
    setSaveStatus('已有出货扣减更新，待一键保存', 'bad');
    setTimeout(clearPreview, 5000);
  }

  function handleOrderFile(file) {
    state.pendingType = 'order';
    parseExcel(file, function(err, rows) {
      if (err) { showPreview('error', '订单表解析失败：' + err.message); return; }
      if (rows.length < 2) { showPreview('error', '订单表没有数据行'); return; }

      // 先尝试从标签行提取订单号和订单日期（如"订单号：26IBOC0849-1"）
      var headerOrderNo = trimOrderNoSuffix(extractLabelValue(rows, '订单号'));
      var headerOrderDate = extractLabelValue(rows, '订单日期');
      if (headerOrderDate) headerOrderDate = fmtDate(headerOrderDate);

      var detected = detectHeader(rows, detectOrderCols, ['model', 'qty']);
      var headers = detected.headers;
      var cols = detected.cols;

      // 如果表头中没有订单号列，但有标签行的订单号，则使用标签值
      var hasOrderNoCol = cols.orderNo >= 0;
      var missing = [];
      if (!hasOrderNoCol && !headerOrderNo) missing.push('订单号');
      if (cols.model === -1) missing.push('型号');
      if (cols.qty === -1) missing.push('数量');
      if (missing.length) {
        showPreview('error', '订单表缺少必要列：' + missing.join('、') + '。检测到的表头：' + headers.join('、'));
        return;
      }

      var parsed = [];
      for (var i = detected.index + 1; i < rows.length; i++) {
        var r = rows[i];
        if (!r || r.length === 0) continue;
        var model = String(r[cols.model] || '').trim();
        var qty = parseNumberLike(r[cols.qty]);
        // 跳过合计行和空行
        if (!model && !qty) continue;
        var rowText = r.join(' ').trim();
        if (rowText.indexOf('合计') >= 0 || rowText.indexOf('备注') >= 0) continue;
        var orderNo = hasOrderNoCol ? trimOrderNoSuffix(r[cols.orderNo]) : headerOrderNo;
        var orderDate = cols.orderDate >= 0 ? fmtDate(r[cols.orderDate]) : headerOrderDate;
        parsed.push({
          品类: cols.category >= 0 ? String(r[cols.category] || '').trim() : '',
          订单号: orderNo,
          订单日期: orderDate || '',
          ID: cols.id >= 0 ? String(r[cols.id] || '').trim() : '',
          型号: model,
          品名: cols.product >= 0 ? String(r[cols.product] || '').trim() : '',
          数量: qty,
          /* 单价优先用总金额÷数量（V列手改的调整会体现在总金额里，自动带出），其次才读单价列 */
          单价: (function() {
            var amt = cols.totalAmount >= 0 ? parseNumberLike(r[cols.totalAmount]) : 0;
            if (amt > 0 && qty > 0) return round4(amt / qty);
            return cols.unitPrice >= 0 ? parseNumberLike(r[cols.unitPrice]) : 0;
          })(),
          总金额: cols.totalAmount >= 0 ? parseNumberLike(r[cols.totalAmount]) : 0,
          客户: cols.customer >= 0 ? String(r[cols.customer] || '').trim() : '',
          抬头: cols.entity >= 0 ? String(r[cols.entity] || '').trim() : '',
          工厂: cols.factory >= 0 ? String(r[cols.factory] || '').trim() : '小松',
          单位: cols.unit >= 0 ? String(r[cols.unit] || '').trim() : ''
        });
      }
      if (!parsed.length) {
        showPreview('error', '未识别到有效数据行，请检查Excel格式。检测到的表头：' + headers.join('、'));
        return;
      }
      state.orderParsed = parsed;
      state.orderPreviewFileName = file.name;
      matchAndPreviewOrders(parsed, file.name);
    });
  }

  function detectCategoryFromFileName(fileName) {
    var name = String(fileName || '').toLowerCase();
    var bestMatch = '';
    var bestScore = 0;
    ORDER_CATEGORIES.forEach(function(cat) {
      var score = 0;
      if (name.indexOf(cat) >= 0) score = cat.length;
      if (score > bestScore) { bestScore = score; bestMatch = cat; }
    });
    return bestMatch;
  }

  /* 品类列为空（Excel公式未存计算结果）时，按品名+型号关键词推断品类 */
  function inferCategoryFromText(text) {
    var t = String(text || '').toUpperCase();
    if (!t) return '';
    if (/空调|清洗套装|套装/.test(t)) return '空调套装';
    if (/制动液|刹车油|DOT4|DOT-4|DOT3|DOT-3|HZY|CLASS\s*[3-7]/.test(t)) return '制动液';
    if (/防冻液|冷却液/.test(t)) return '防冻液';
    if (/柴机油|柴油|CH-4|CH4|CI-4|CI4|CJ-4|CJ4|CK-4|CK4/.test(t)) return '柴机油';
    if (/机油|润滑油|全合成|半合成|蓝油|GF-7|GF-6|ACEA|W-\d{2}|W\d{2}|SQ|SP|SN|SL|SM/.test(t)) return '润滑油';
    return '';
  }

  function matchAndPreviewOrders(parsed, fileName) {
    var autoCategory = detectCategoryFromFileName(fileName);
    state.orderPreviewRows = parsed.map(function(o) {
      return {
        品类: o.品类 || inferCategoryFromText(o.品名 + ' ' + (o.型号 || '')) || autoCategory || '',
        订单号: o.订单号,
        订单日期: o.订单日期 || '',
        ID: o.ID || '',
        型号: o.型号,
        SKU编码: o.型号,
        品名: o.品名 || '',
        产品名称: o.品名 || '',
        数量: parseNumberLike(o.数量),
        单价: parseNumberLike(o.单价),
        总金额: parseNumberLike(o.总金额),
        客户: o.客户,
        抬头: o.抬头,
        工厂: o.工厂 || '小松',
        单位: o.单位,
        行数: 1
      };
    });
    state.orderPreviewFileName = fileName;
    state.autoCategory = autoCategory;
    renderOrderPreview();
  }

  function orderPreviewStatus(row) {
    var data = window.LAIKE_DASHBOARD_DATA;
    var key = rowKey(row);
    for (var i = 0; i < data.rows.length; i++) {
      var r = data.rows[i];
      if (rowKey(r) === key) {
        return { exists: true, text: '追加到历史订单', afterRemain: Number(r.工厂总订单 || 0) + parseNumberLike(row.数量) - Number(r.已发货数量 || 0) };
      }
    }
    return { exists: false, text: '新增订单', afterRemain: parseNumberLike(row.数量) };
  }

  function renderOrderPreview() {
    var rows = state.orderPreviewRows || [];
    /* 品类下拉：内置品类 + 本文件里实际出现的品类（如 柴油机油/齿轮油/液压油 等） */
    var catList = collectCategories(rows);
    var addCount = rows.filter(function(r) { return orderPreviewStatus(r).exists; }).length;
    var newCount = rows.length - addCount;
    var html = '<div class="preview-header">' +
      '<h3>订单表智能识别结果</h3>' +
      '<p>文件：<strong>' + esc(state.orderPreviewFileName) + '</strong>；共识别 <strong>' + rows.length + '</strong> 行，其中新增 <strong>' + newCount + '</strong> 行，追加 <strong>' + addCount + '</strong> 行。请选择品类后确认提交，提交前不会修改订单数据。</p>' +
      '</div>';
    if (rows.length) {
      html += '<div class="table-wrap" style="max-height:360px"><table><thead><tr>' +
        '<th>品类</th><th>订单号</th><th>ID号</th><th>订单日期</th><th>GY型号</th><th>品名</th><th>数量</th><th>单价(成本)</th><th>总金额</th><th>提交后状态</th><th>操作</th>' +
        '</tr></thead><tbody>';
      rows.forEach(function(r, i) {
        var st = orderPreviewStatus(r);
        var catOptions = catList.map(function(c) {
          return '<option value="' + esc(c) + '"' + (r.品类 === c ? ' selected' : '') + '>' + esc(c) + '</option>';
        }).join('');
        var catSelect = '<select class="preview-input" data-order-field="品类" data-order-index="' + i + '">' +
          '<option value=""' + (!r.品类 ? ' selected' : '') + '>请选择</option>' + catOptions + '</select>';
        html += '<tr>' +
          '<td>' + catSelect + '</td>' +
          '<td><input class="preview-input mono" data-order-field="订单号" data-order-index="' + i + '" value="' + esc(r.订单号) + '"></td>' +
          '<td><input class="preview-input mono" data-order-field="ID" data-order-index="' + i + '" value="' + esc(r.ID) + '"></td>' +
          '<td><input class="preview-input" data-order-field="订单日期" data-order-index="' + i + '" value="' + esc(r.订单日期) + '"></td>' +
          '<td><input class="preview-input mono" data-order-field="型号" data-order-index="' + i + '" value="' + esc(r.型号) + '"></td>' +
          '<td><input class="preview-input" data-order-field="品名" data-order-index="' + i + '" value="' + esc(r.品名) + '"></td>' +
          '<td><input class="preview-input num" type="number" min="0" step="1" data-order-field="数量" data-order-index="' + i + '" value="' + esc(r.数量) + '"></td>' +
          '<td><input class="preview-input num" type="number" min="0" step="0.01" data-order-field="单价" data-order-index="' + i + '" value="' + esc(r.单价) + '"></td>' +
          '<td><input class="preview-input num" type="number" min="0" step="0.01" data-order-field="总金额" data-order-index="' + i + '" value="' + esc(r.总金额) + '"></td>' +
          '<td>' + esc(st.text) + '；剩余 ' + num(st.afterRemain) + '</td>' +
          '<td><button type="button" class="preview-delete-btn" data-order-delete="' + i + '">删除</button></td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    } else {
      html += '<p>当前预览没有可提交的订单行。</p>';
    }
    var noCatCount = rows.filter(function(r) { return !r.品类; }).length;
    var submitDisabled = !rows.length || noCatCount > 0;
    var hint = noCatCount > 0 ? '有 <strong>' + noCatCount + '</strong> 行未选择品类，请选择品类后再提交' : '「确认提交」= 累加；「以本次上传为准」= 整表覆盖（已发货自动保留）；「只更新单价」= 按订单+ID逐单改单价；「只改品类」= 仅改品类；「按表格校准」= 单价+已发货逐行校准，不改工厂总订单';
    var autoCatHtml =
      (state.autoCategory
        ? '<span style="margin-right:12px;font-size:13px;color:var(--accent)">从文件名识别到品类：<strong>' + esc(state.autoCategory) + '</strong></span>'
        : '<span style="margin-right:12px;font-size:13px;color:var(--accent)">品类列未取到值时，已按品名/型号自动推断</span>') +
      '<button type="button" class="btn-primary" id="autoFillCatBtn" style="padding:4px 12px;font-size:13px">一键填充所有行</button>' +
      '<select id="bulkCatSelect" class="preview-input" style="margin-left:8px;padding:4px 8px;width:auto"><option value="">修改为...</option>' +
      catList.map(function(c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('') + '</select>';
    html += '<div class="update-bar">' +
      '<div style="margin-bottom:8px">' + autoCatHtml + '</div>' +
      '<button class="btn-primary" id="applyOrderBtn"' + (submitDisabled ? ' disabled' : '') + '>确认提交新增订单</button>' +
      '<button class="btn-primary" id="categoryOnlyBtn"' + (submitDisabled ? ' disabled' : '') + ' style="background:#0f766e;border-color:#0f766e;margin-left:8px;">只改品类（不动库存）</button>' +
      '<button class="btn-primary" id="priceOnlyBtn"' + (submitDisabled ? ' disabled' : '') + ' style="background:#7c3aed;border-color:#7c3aed;margin-left:8px;">只更新单价（按订单+ID）</button>' +
      '<button class="btn-primary" id="reconcileBtn"' + (submitDisabled ? ' disabled' : '') + ' style="background:#b45309;border-color:#b45309;margin-left:8px;">按表格校准（单价+已发货）</button>' +
      '<button class="btn-primary" id="rebuildOrderBtn"' + (submitDisabled ? ' disabled' : '') + ' style="background:#c2410c;border-color:#c2410c;margin-left:8px;">以本次上传为准（覆盖订单）</button>' +
      '<button id="cancelUpdateBtn">取消</button>' +
      '<span class="hint">' + hint + '</span>' +
      '</div>';
    showPreview('ok', html);
    document.getElementById('applyOrderBtn').addEventListener('click', function() { applyOrderUpdate(); });
    document.getElementById('categoryOnlyBtn').addEventListener('click', function() { applyOrderCategoryOnly(); });
    document.getElementById('priceOnlyBtn').addEventListener('click', function() { applyOrderPriceOnly(); });
    document.getElementById('reconcileBtn').addEventListener('click', function() { applyOrderReconcile(); });
    document.getElementById('rebuildOrderBtn').addEventListener('click', function() { applyOrderRebuild(); });
    document.getElementById('cancelUpdateBtn').addEventListener('click', clearPreview);
    var autoFillBtn = document.getElementById('autoFillCatBtn');
    if (autoFillBtn) {
      autoFillBtn.addEventListener('click', function() {
        /* 无文件名品类时，按每行品名/型号重新推断 */
        state.orderPreviewRows.forEach(function(r) {
          var cat = state.autoCategory || inferCategoryFromText((r.品名 || '') + ' ' + (r.型号 || ''));
          if (cat) r.品类 = cat;
        });
        renderOrderPreview();
      });
    }
    var bulkCatSelect = document.getElementById('bulkCatSelect');
    if (bulkCatSelect) {
      bulkCatSelect.addEventListener('change', function() {
        if (!bulkCatSelect.value) return;
        state.orderPreviewRows.forEach(function(r) { r.品类 = bulkCatSelect.value; });
        renderOrderPreview();
      });
    }
    bindOrderPreviewEvents();
  }

  function bindOrderPreviewEvents() {
    var el = activePreviewEl();
    el.querySelectorAll('[data-order-field]').forEach(function(input) {
      input.addEventListener('change', function() {
        var idx = parseInt(input.getAttribute('data-order-index'), 10);
        var field = input.getAttribute('data-order-field');
        if (!state.orderPreviewRows[idx]) return;
        var numericFields = ['数量', '单价', '总金额'];
        state.orderPreviewRows[idx][field] = numericFields.indexOf(field) >= 0 ? parseNumberLike(input.value) : input.value.trim();
        if (field === '型号') state.orderPreviewRows[idx].SKU编码 = state.orderPreviewRows[idx].型号;
        if (field === '品名') state.orderPreviewRows[idx].产品名称 = state.orderPreviewRows[idx].品名;
        renderOrderPreview();
      });
    });
    el.querySelectorAll('[data-order-delete]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var idx = parseInt(btn.getAttribute('data-order-delete'), 10);
        state.orderPreviewRows.splice(idx, 1);
        renderOrderPreview();
      });
    });
  }

  function applyOrderUpdate() {
    var data = window.LAIKE_DASHBOARD_DATA;
    var previewRows = state.orderPreviewRows || [];
    if (!previewRows.length) return;
    var noCat = previewRows.filter(function(r) { return !r.品类; });
    if (noCat.length) {
      showPreview('error', '有 ' + noCat.length + ' 行未选择品类，请选择品类后再提交。');
      return;
    }
    var existingMap = {};
    data.rows.forEach(function(r, i) {
      var key = rowKey(r);
      if (existingMap[key] === undefined) existingMap[key] = i;
    });
    var grouped = {};
    previewRows.forEach(function(o) {
      if (!o.订单号 && !o.SKU编码 && !o.ID && !parseNumberLike(o.数量)) return;
      var key = rowKey(o);
      if (!grouped[key]) grouped[key] = { 品类: o.品类, 订单号: o.订单号, ID: o.ID || '', 订单日期: o.订单日期, SKU编码: o.SKU编码, 型号: o.型号, 品名: o.品名, 产品名称: o.品名, 数量: 0, 单价: o.单价, 总金额: 0, 客户: o.客户, 抬头: o.抬头, 工厂: o.工厂, 单位: o.单位, 行数: 0 };
      grouped[key].数量 += parseNumberLike(o.数量);
      grouped[key].总金额 += parseNumberLike(o.总金额);
      grouped[key].行数++;
    });
    Object.values(grouped).forEach(function(g) {
      var key = rowKey(g);
      if (existingMap[key] !== undefined) {
        data.rows[existingMap[key]].工厂总订单 += g.数量;
        data.rows[existingMap[key]].订单原始行数 += g.行数;
        if (g.订单日期 && !data.rows[existingMap[key]].订单日期) data.rows[existingMap[key]].订单日期 = g.订单日期;
        if (g.单价) data.rows[existingMap[key]].单价 = g.单价;
        if (g.总金额) data.rows[existingMap[key]].总金额 = (data.rows[existingMap[key]].总金额 || 0) + g.总金额;
      } else {
        data.rows.push({
          品类: g.品类,
          工厂: g.工厂,
          订单号: g.订单号,
          ID: g.ID || '',
          订单日期: g.订单日期,
          SKU编码: g.SKU编码,
          型号: g.型号,
          产品名称: g.产品名称,
          品名: g.品名,
          客户: g.客户,
          抬头: g.抬头,
          单位: g.单位,
          单价: g.单价,
          总金额: g.总金额,
          工厂总订单: g.数量,
          已发货数量: 0,
          工厂剩余数量: g.数量,
          发货进度: 0,
          状态: '待发货',
          出货次数: 0,
          最晚发货: '',
          出货去向: '',
          订单原始行数: g.行数
        });
      }
    });
    data.meta.orderSource = state.orderFileName || '用户上传订单表';
    data.meta.orderRows = Number(data.meta.orderRows || 0) + previewRows.length;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    var saved = window.LAIKE_STORAGE && window.LAIKE_STORAGE.save && window.LAIKE_STORAGE.save(false);
    window.LAIKE_APP.refresh();
    clearPreview();
    state.orderPreviewRows = [];
    showPreview('success', '<div class="preview-header"><h3>订单追加完成，待一键保存</h3><p>已将上传的订单数据累计到现有数据，已发货数量保持不变。工厂总订单 <strong>' + num(data.summary.工厂总订单) + '</strong>，已发货 <strong>' + num(data.summary.已发货数量) + '</strong>，工厂剩余 <strong>' + num(data.summary.工厂剩余数量) + '</strong>。' + (saved ? '当前浏览器已暂存，请点击下方“一键保存”。' : '注意：本地暂存失败，请不要关闭页面，先联系处理。') + '</p></div>');
    setSaveStatus('已有新订单更新，待一键保存', 'bad');
    setTimeout(clearPreview, 5000);
  }

  /* 合并历史遗留的完全重复行（同一 品类+订单号+ID 或 品类+订单号+SKU 被拆成多行） */
  function mergeDuplicateRows(data) {
    var seen = {};
    var out = [];
    var merged = 0;
    (data.rows || []).forEach(function(r) {
      var key = rowKey(r);
      var hit = seen[key];
      if (hit) {
        hit.工厂总订单 = Number(hit.工厂总订单 || 0) + Number(r.工厂总订单 || 0);
        hit.已发货数量 = Number(hit.已发货数量 || 0) + Number(r.已发货数量 || 0);
        hit.总金额 = Number(hit.总金额 || 0) + Number(r.总金额 || 0);
        hit.订单原始行数 = Number(hit.订单原始行数 || 0) + Number(r.订单原始行数 || 0);
        if ((!hit.单价 || hit.单价 === 0) && r.单价) hit.单价 = r.单价;
        if (!hit.产品名称 && r.产品名称) hit.产品名称 = r.产品名称;
        if (!hit.ID && r.ID) hit.ID = r.ID;
        merged++;
        return;
      }
      seen[key] = r;
      out.push(r);
    });
    if (merged) data.rows = out;
    return merged;
  }

  function rebuildSummaries(data) {
    mergeDuplicateRows(data);
    data.rows.forEach(function(r) {
      r.工厂剩余数量 = r.工厂总订单 - r.已发货数量;
      r.发货进度 = r.工厂总订单 > 0 ? r.已发货数量 / r.工厂总订单 : 0;
      /* 如果单价为空但总金额和数量存在，反推单价 */
      if ((!r.单价 || r.单价 === 0) && r.总金额 && r.工厂总订单) {
        r.单价 = r.总金额 / r.工厂总订单;
      }
      /* 如果总金额为空但单价和数量存在，补算总金额 */
      if ((!r.总金额 || r.总金额 === 0) && r.单价 && r.工厂总订单) {
        r.总金额 = r.单价 * r.工厂总订单;
      }
      r.剩余库存余额 = r.工厂剩余数量 * (r.单价 || 0);
      if (r.已发货数量 <= 0) r.状态 = '待发货';
      else if (r.已发货数量 > r.工厂总订单) r.状态 = '超发异常';
      else if (r.已发货数量 >= r.工厂总订单) r.状态 = '全部发完';
      else r.状态 = '部分发货';
    });
    var total = { 订单SKU行: data.rows.length, 工厂总订单: 0, 已发货数量: 0, 工厂剩余数量: 0, 剩余库存余额: 0, 未匹配出货行数: (data.unmatched || []).length };
    data.rows.forEach(function(r) {
      total.工厂总订单 += r.工厂总订单;
      total.已发货数量 += r.已发货数量;
      total.工厂剩余数量 += r.工厂剩余数量;
      total.剩余库存余额 += r.剩余库存余额;
    });
    data.summary = total;
    var catMap = {};
    var catSkuSet = {};
    data.rows.forEach(function(r) {
      if (!catMap[r.品类]) catMap[r.品类] = { 品类: r.品类, 工厂总订单: 0, 已发货数量: 0, 工厂剩余数量: 0, 剩余库存余额: 0, 订单SKU行: 0, SKU数: 0, 超发SKU行: 0 };
      var c = catMap[r.品类];
      c.工厂总订单 += r.工厂总订单;
      c.已发货数量 += r.已发货数量;
      c.工厂剩余数量 += r.工厂剩余数量;
      c.剩余库存余额 += r.剩余库存余额;
      c.订单SKU行++;
      if (r.状态 === '超发异常') c.超发SKU行++;
      catSkuSet[r.品类 + '|' + (r.ID ? 'ID:' + r.ID : 'SKU:' + r.SKU编码)] = true;
    });
    Object.keys(catSkuSet).forEach(function(key) {
      var cat = key.split('|')[0];
      if (catMap[cat]) catMap[cat].SKU数++;
    });
    data.categorySummary = Object.values(catMap);
    var orderMap = {};
    data.rows.forEach(function(r) {
      var key = r.订单号;
      if (!orderMap[key]) orderMap[key] = { 品类: r.品类, 订单号: r.订单号, 工厂总订单: 0, 已发货数量: 0, 工厂剩余数量: 0, 剩余库存余额: 0, SKU行数: 0, 状态: '' };
      var o = orderMap[key];
      o.工厂总订单 += r.工厂总订单;
      o.已发货数量 += r.已发货数量;
      o.工厂剩余数量 += r.工厂剩余数量;
      o.剩余库存余额 += r.剩余库存余额;
      o.SKU行数++;
    });
    Object.values(orderMap).forEach(function(o) {
      if (o.已发货数量 <= 0) o.状态 = '待发货';
      else if (o.工厂剩余数量 <= 0) o.状态 = '全部发完';
      else o.状态 = '部分发货';
    });
    data.orderSummary = Object.values(orderMap);
    var skuMap = {};
    data.rows.forEach(function(r) {
      var key = r.品类 + '|' + (r.ID ? 'ID:' + r.ID : 'SKU:' + r.SKU编码);
      if (!skuMap[key]) skuMap[key] = { 品类: r.品类, ID: r.ID || '', SKU编码: r.SKU编码, 产品名称: r.产品名称, 工厂总订单: 0, 已发货数量: 0, 工厂剩余数量: 0, 剩余库存余额: 0, 订单行数: 0 };
      var s = skuMap[key];
      s.工厂总订单 += r.工厂总订单;
      s.已发货数量 += r.已发货数量;
      s.工厂剩余数量 += r.工厂剩余数量;
      s.剩余库存余额 += r.剩余库存余额;
      s.订单行数++;
    });
    data.skuSummary = Object.values(skuMap).sort(function(a, b) { return b.工厂总订单 - a.工厂总订单; });
  }

  function applyOrderReconcile() {
    var data = window.LAIKE_DASHBOARD_DATA;
    var previewRows = state.orderPreviewRows || [];
    if (!previewRows.length) return;
    var infoMap = {};
    previewRows.forEach(function(o) {
      var key = rowKey(o);
      var p = parseNumberLike(o.单价);
      var hasShip = !(o.已发货数量 === null || o.已发货数量 === undefined || o.已发货数量 === '');
      if (!infoMap[key]) infoMap[key] = { price: 0, ship: null };
      if (p > 0) infoMap[key].price = p;
      if (hasShip) infoMap[key].ship = parseNumberLike(o.已发货数量);
    });
    var keys = Object.keys(infoMap).filter(function(k) {
      return infoMap[k].price > 0 || infoMap[k].ship !== null;
    });
    if (!keys.length) {
      showPreview('error', '本次上传文件里既没有「单价」也没有「已发货数量/出库数量」列，无法校准。');
      return;
    }
    var hasShipCol = keys.some(function(k) { return infoMap[k].ship !== null; });
    /* 先合并历史重复行，避免同一订单号+型号被写两遍 */
    mergeDuplicateRows(data);
    var matched = 0, priceChanged = 0, shipChanged = 0, hit = {};
    data.rows.forEach(function(r) {
      var key = rowKey(r);
      var info = infoMap[key];
      if (!info) return;
      hit[key] = true;
      matched++;
      if (info.price > 0 && Math.abs(Number(r.单价 || 0) - info.price) > 0.0001) {
        r.单价 = info.price;
        priceChanged++;
      }
      if (info.ship !== null && Math.abs(Number(r.已发货数量 || 0) - info.ship) > 0.0001) {
        r.已发货数量 = info.ship;
        shipChanged++;
      }
    });
    var missing = keys.filter(function(k) { return !hit[k]; });
    if (!matched) {
      showPreview('error', '上传表的「订单号+型号」在系统里一条都没匹配上，未做任何修改。');
      return;
    }
    var ok = window.confirm(
      '确认按本次上传校准？\n\n' +
      '· 按「订单号 + 型号(GY号)」逐行对应\n' +
      '· 单价 = 表里该行自己的成本单价\n' +
      (hasShipCol ? '· 已发货数量 = 表里该行的「出库数量」\n' : '· 表中未包含已发货数量列，本次只校准单价\n') +
      '· 工厂总订单数量不变，出货流水不变\n' +
      '· 剩余数量 = 工厂总订单 - 已发货数量，会自动重算\n\n' +
      '将匹配 ' + matched + ' 行，其中单价改动 ' + priceChanged + ' 行，已发货数量改动 ' + shipChanged + ' 行。'
    );
    if (!ok) return;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    window.LAIKE_APP.refresh();
    clearPreview();
    state.orderPreviewRows = [];
    setSaveStatus('已按表格校准单价与已发货数量，待一键保存', 'bad');
    var msg = '<div class="preview-header"><h3>校准完成（工厂总订单未改动）</h3>' +
      '<p>匹配到 <strong>' + matched + '</strong> 行；单价改动 <strong>' + priceChanged + '</strong> 行，已发货数量改动 <strong>' + shipChanged + '</strong> 行。剩余数量已按「工厂总订单 − 已发货数量」重新计算。</p>';
    if (missing.length) msg += '<p>有 <strong>' + missing.length + '</strong> 个「订单号+型号」在系统中不存在，已跳过。</p>';
    msg += '<p>当前只是页面数据，请点击顶部「一键保存」写入本地浏览器。</p></div>';
    showPreview('success', msg);
  }

  /* 仅按订单号+SKU 更新单价：数量/已发货/剩余数量/出货流水 一律不动 */
  function applyOrderPriceOnly() {
    var data = window.LAIKE_DASHBOARD_DATA;
    var previewRows = state.orderPreviewRows || [];
    if (!previewRows.length) return;
    var priceMap = {};
    var conflict = 0;
    previewRows.forEach(function(o) {
      var p = parseNumberLike(o.单价);
      if (!(p > 0)) return;
      var key = rowKey(o);
      if (priceMap[key] === undefined) priceMap[key] = p;
      else if (Math.abs(priceMap[key] - p) > 0.0001) conflict++;
    });
    var keys = Object.keys(priceMap);
    if (!keys.length) {
      showPreview('error', '本次上传文件里没有读到单价，请确认表格有「单价」列且已填值。');
      return;
    }
    var changed = 0;
    var matched = 0;
    var hit = {};
    data.rows.forEach(function(r) {
      var key = rowKey(r);
      if (priceMap[key] === undefined) return;
      hit[key] = true;
      matched++;
      if (Math.abs(Number(r.单价 || 0) - priceMap[key]) > 0.0001) {
        r.单价 = priceMap[key];
        changed++;
      }
    });
    var missingKeys = keys.filter(function(k) { return !hit[k]; });
    if (!matched) {
      showPreview('error', '上传表中的「订单号+型号」在系统里一条都没匹配上，未做任何修改。请确认订单号与系统内一致。');
      return;
    }
    var ok = window.confirm(
      '确认按本次上传更新单价？\n\n' +
      '· 按「订单号 + 型号(GY号)」逐行对应，每个订单用自己那一行的单价\n' +
      '· 只改单价，不改数量\n' +
      '· 工厂总订单、已发货数量、工厂剩余数量、出货流水 全部不动\n\n' +
      '将匹配 ' + matched + ' 行，其中 ' + changed + ' 行单价会被更新。'
    );
    if (!ok) return;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    window.LAIKE_APP.refresh();
    clearPreview();
    state.orderPreviewRows = [];
    setSaveStatus('单价已按订单更新，待一键保存', 'bad');
    var msg = '<div class="preview-header"><h3>单价更新完成（数量与出货未改动）</h3>' +
      '<p>匹配到 <strong>' + matched + '</strong> 行，其中 <strong>' + changed + '</strong> 行单价已按「订单号+型号」对应的价格更新。工厂总订单、已发货数量、工厂剩余数量、出货流水均未改动。</p>';
    if (missingKeys.length) msg += '<p>另有 <strong>' + missingKeys.length + '</strong> 个「订单号+型号」在系统中不存在，已跳过。</p>';
    if (conflict) msg += '<p>提示：上传表中 <strong>' + conflict + '</strong> 行存在同一订单号+型号对应多个单价的情况，已按第一条为准。</p>';
    msg += '<p>当前只是页面数据，请点击顶部「一键保存」写入本地浏览器。</p></div>';
    showPreview('success', msg);
  }

  /* 仅修正品类：只改现有订单行的品类，数量/已发货/剩余库存一律不动 */
  function applyOrderCategoryOnly() {
    var data = window.LAIKE_DASHBOARD_DATA;
    var previewRows = state.orderPreviewRows || [];
    if (!previewRows.length) return;
    var noCat = previewRows.filter(function(r) { return !r.品类; });
    if (noCat.length) {
      showPreview('error', '有 ' + noCat.length + ' 行未选择品类，请选择品类后再提交。');
      return;
    }
    var catMap = {};
    var conflict = 0;
    previewRows.forEach(function(o) {
      var key = rowKey(o);
      if (!catMap[key]) catMap[key] = o.品类;
      else if (catMap[key] !== o.品类) conflict++;
    });
    var changed = 0;
    var matched = 0;
    var hit = {};
    data.rows.forEach(function(r) {
      var key = rowKey(r);
      var cat = catMap[key];
      if (!cat) return;
      hit[key] = true;
      matched++;
      if (r.品类 !== cat) {
        r.品类 = cat;
        changed++;
      }
    });
    var missingKeys = Object.keys(catMap).filter(function(k) { return !hit[k]; });
    if (!matched) {
      showPreview('error', '上传表中的「订单号+SKU」在系统里一条都没匹配上，未做任何修改。请确认订单号的格式与系统一致。');
      return;
    }
    var ok = window.confirm(
      '确认只修改品类？\n\n' +
      '· 只改现有订单行的「品类」字段\n' +
      '· 工厂总订单、已发货数量、工厂剩余数量、单价、金额 全部保持不变\n' +
      '· 不新增订单行，不删除订单行\n\n' +
      '将匹配 ' + matched + ' 行，其中 ' + changed + ' 行品类会被修改。'
    );
    if (!ok) return;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    window.LAIKE_APP.refresh();
    clearPreview();
    state.orderPreviewRows = [];
    setSaveStatus('品类已修正，待一键保存', 'bad');
    var msg = '<div class="preview-header"><h3>品类修改完成（库存未改动）</h3>' +
      '<p>匹配到 <strong>' + matched + '</strong> 行，其中 <strong>' + changed + '</strong> 行品类已改为本次上传的值。工厂总订单、已发货数量、工厂剩余数量、单价、金额均未改动。</p>';
    if (missingKeys.length) msg += '<p>另有 <strong>' + missingKeys.length + '</strong> 个「订单号+SKU」在系统中不存在，已跳过（不会新增行）。</p>';
    if (conflict) msg += '<p>提示：上传表中 <strong>' + conflict + '</strong> 行存在同一订单号+SKU对应多个品类的情况，已按第一条为准。</p>';
    msg += '<p>当前只是页面数据，请点击顶部「一键保存」写入本地浏览器。</p></div>';
    showPreview('success', msg);
  }

  /* 以本次上传为准：整表覆盖订单数据，已发货等状态按「订单号+SKU」保留 */
  function applyOrderRebuild() {
    var data = window.LAIKE_DASHBOARD_DATA;
    var previewRows = state.orderPreviewRows || [];
    if (!previewRows.length) return;
    var noCat = previewRows.filter(function(r) { return !r.品类; });
    if (noCat.length) {
      showPreview('error', '有 ' + noCat.length + ' 行未选择品类，请选择品类后再提交。');
      return;
    }
    var ok = window.confirm(
      '确认「以本次上传为准」覆盖订单数据？\n\n' +
      '· 现有订单行将被本次上传的表格整体替换（旧订单行全部清除）\n' +
      '· 已发货数量 / 出货次数 / 最晚发货 / 出货去向 会按「订单号 + SKU」自动保留\n' +
      '· 品类、数量、单价、总金额全部以本次上传为准\n' +
      '· 出货流水、未匹配记录、导出记录保持不变\n\n' +
      '覆盖前会自动留存一份快照，可在完成后点「撤销本次覆盖」恢复。'
    );
    if (!ok) return;

    /* 1. 汇总旧的发货状态，按 订单号|SKU 建立索引 */
    var shipMap = {};
    (data.rows || []).forEach(function(r) {
      var key = rowKey(r);
      if (!shipMap[key]) shipMap[key] = { 已发货数量: 0, 出货次数: 0, 最晚发货: '', 出货去向: '' };
      var s = shipMap[key];
      s.已发货数量 += Number(r.已发货数量 || 0);
      s.出货次数 += Number(r.出货次数 || 0);
      s.最晚发货 = latestDate(s.最晚发货, r.最晚发货 ? [r.最晚发货] : []);
      if (String(r.出货去向 || '').length > s.出货去向.length) s.出货去向 = String(r.出货去向 || '');
    });

    /* 2. 覆盖前留快照 */
    try {
      localStorage.setItem('laike_inventory_dashboard_pre_rebuild_v1', JSON.stringify(data));
    } catch (e) {}

    /* 3. 按 品类|订单号|SKU 归并本次上传行 */
    var grouped = {};
    previewRows.forEach(function(o) {
      if (!o.订单号 && !o.SKU编码 && !parseNumberLike(o.数量)) return;
      var key = o.品类 + '|' + o.订单号 + '|' + o.SKU编码;
      if (!grouped[key]) grouped[key] = { 品类: o.品类, 订单号: o.订单号, 订单日期: o.订单日期, SKU编码: o.SKU编码, 型号: o.型号, 品名: o.品名, 产品名称: o.品名, 数量: 0, 单价: o.单价, 总金额: 0, 客户: o.客户, 抬头: o.抬头, 工厂: o.工厂, 单位: o.单位, 行数: 0 };
      grouped[key].数量 += parseNumberLike(o.数量);
      grouped[key].总金额 += parseNumberLike(o.总金额);
      grouped[key].行数++;
    });

    /* 4. 生成新的订单行 */
    var newRows = [];
    Object.values(grouped).forEach(function(g) {
      var key = rowKey(g);
      var ship = shipMap[shipKey];
      if (ship) delete shipMap[shipKey];
      var shipped = ship ? ship.已发货数量 : 0;
      var total = g.数量;
      newRows.push({
        品类: g.品类,
        工厂: g.工厂,
        订单号: g.订单号,
        订单日期: g.订单日期,
        SKU编码: g.SKU编码,
        型号: g.型号,
        产品名称: g.产品名称,
        品名: g.品名,
        客户: g.客户,
        抬头: g.抬头,
        单位: g.单位,
        单价: g.单价,
        总金额: g.总金额,
        工厂总订单: total,
        已发货数量: shipped,
        工厂剩余数量: total - shipped,
        发货进度: total > 0 ? shipped / total : 0,
        状态: shipped <= 0 ? '待发货' : shipped > total ? '超发异常' : shipped >= total ? '全部发完' : '部分发货',
        出货次数: ship ? ship.出货次数 : 0,
        最晚发货: ship ? ship.最晚发货 : '',
        出货去向: ship ? ship.出货去向 : '',
        订单原始行数: g.行数
      });
    });

    data.rows = newRows;
    data.meta.orderSource = state.orderPreviewFileName || state.orderFileName || '用户重新上传订单表（覆盖）';
    data.meta.orderRows = previewRows.length;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    window.LAIKE_APP.refresh();
    clearPreview();
    state.orderPreviewRows = [];
    setSaveStatus('订单已按本次上传覆盖重建，待一键保存', 'bad');
    showPreview('success', '<div class="preview-header"><h3>订单已按本次上传覆盖重建</h3>' +
      '<p>共重建 <strong>' + newRows.length + '</strong> 个「品类+订单号+SKU」行，品类与数量全部以本次上传为准，已发货数量已按订单号+SKU 自动保留。工厂总订单 <strong>' + num(data.summary.工厂总订单) + '</strong>，已发货 <strong>' + num(data.summary.已发货数量) + '</strong>，工厂剩余 <strong>' + num(data.summary.工厂剩余数量) + '</strong>。</p>' +
      '<p>当前只是页面数据，请点击顶部「一键保存」写入本地浏览器。</p>' +
      '<p><button class="btn-primary" id="restorePreRebuildBtn" type="button">撤销本次覆盖</button></p></div>');
    var restoreBtn = document.getElementById('restorePreRebuildBtn');
    if (restoreBtn) restoreBtn.addEventListener('click', restorePreRebuildData);
  }

  function restorePreRebuildData() {
    var raw = null;
    try { raw = localStorage.getItem('laike_inventory_dashboard_pre_rebuild_v1'); } catch (e) {}
    if (!raw) {
      showPreview('error', '未找到覆盖前的快照，无法撤销。');
      return;
    }
    try {
      window.LAIKE_DASHBOARD_DATA = JSON.parse(raw);
      window.LAIKE_APP.refresh();
      clearPreview();
      setSaveStatus('已恢复到覆盖前的订单数据，请确认后点击「一键保存」', 'bad');
      showPreview('success', '<div class="preview-header"><h3>已恢复到覆盖前的订单数据</h3><p>当前只是页面数据，请点击顶部「一键保存」写入本地浏览器。如果不想要这次恢复，刷新页面即可回到覆盖后的数据。</p></div>');
    } catch (err) {
      showPreview('error', '恢复失败：' + (err && err.message ? err.message : err));
    }
  }

  /* 合并历史遗留的完全重复行（同一 品类+订单号+SKU 被拆成多行） */
  function mergeDuplicateRows(data) {
    var seen = {};
    var out = [];
    var merged = 0;
    (data.rows || []).forEach(function(r) {
      var key = rowKey(r);
      var hit = seen[key];
      if (hit) {
        hit.工厂总订单 = Number(hit.工厂总订单 || 0) + Number(r.工厂总订单 || 0);
        hit.已发货数量 = Number(hit.已发货数量 || 0) + Number(r.已发货数量 || 0);
        hit.总金额 = Number(hit.总金额 || 0) + Number(r.总金额 || 0);
        hit.订单原始行数 = Number(hit.订单原始行数 || 0) + Number(r.订单原始行数 || 0);
        if ((!hit.单价 || hit.单价 === 0) && r.单价) hit.单价 = r.单价;
        if (!hit.产品名称 && r.产品名称) hit.产品名称 = r.产品名称;
        merged++;
        return;
      }
      seen[key] = r;
      out.push(r);
    });
    if (merged) data.rows = out;
    return merged;

  }

  function showPreview(type, html) {
    var el = activePreviewEl();
    el.style.display = 'block';
    el.className = 'upload-preview ' + (type === 'error' ? 'preview-error' : type === 'success' ? 'preview-success' : '');
    el.innerHTML = html;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function clearPreview() {
    var el = activePreviewEl();
    el.style.display = 'none';
    el.innerHTML = '';
  }

  function activePreviewEl() {
    var id = state.pendingType === 'order' ? 'orderUploadPreview' : state.pendingType === 'shipment' ? 'shipUploadPreview' : 'uploadPreview';
    return document.getElementById(id) || document.getElementById('uploadPreview');
  }

  function setSaveStatus(text, type) {
    var el = document.getElementById('oneClickSaveStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'save-status' + (type ? ' ' + type : '');
  }

  function oneClickSave() {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) {
      setSaveStatus('当前没有可保存的数据', 'bad');
      return;
    }
    setSaveStatus('正在保存到本地浏览器...', '');
    var localSaved = window.LAIKE_STORAGE && window.LAIKE_STORAGE.save && window.LAIKE_STORAGE.save(false);
    if (!localSaved) {
      setSaveStatus('本地保存失败，请先不要关闭页面', 'bad');
      return;
    }
    setSaveStatus('已保存到本地浏览器。建议定期点"导出备份文件"保存到电脑硬盘。', 'ok');
  }

  /* ========== 手动录入新订单 ========== */
  var manualRows = [];
  var MANUAL_CATEGORIES = ['润滑油', '制动液', '空调套装', '防冻液', '柴机油'];

  function emptyManualRow() {
    return { 品类: '', 工厂: '小松', 订单号: '', SKU编码: '', 产品名称: '', 下单数量: 0 };
  }

  function manualRowStatus(row) {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) return { exists: false, text: '新增订单', afterRemain: parseNumberLike(row.下单数量) };
    var key = row.品类 + '|' + row.订单号 + '|' + row.SKU编码;
    for (var i = 0; i < data.rows.length; i++) {
      var r = data.rows[i];
      if (r.品类 + '|' + r.订单号 + '|' + r.SKU编码 === key) {
        return { exists: true, text: '追加到历史订单', afterRemain: Number(r.工厂总订单 || 0) + parseNumberLike(row.下单数量) - Number(r.已发货数量 || 0) };
      }
    }
    return { exists: false, text: '新增订单', afterRemain: parseNumberLike(row.下单数量) };
  }

  function renderManualEntry() {
    var container = document.getElementById('manualEntryContainer');
    if (!container) return;
    var html = '<div class="manual-table-wrap"><table><thead><tr>' +
      '<th>品类</th><th>工厂</th><th>订单号</th><th>SKU编码</th><th>产品名称</th><th>下单数量</th><th>提交后状态</th><th>操作</th>' +
      '</tr></thead><tbody>';
    manualRows.forEach(function(r, i) {
      var st = manualRowStatus(r);
      var catOptions = MANUAL_CATEGORIES.map(function(c) {
        return '<option value="' + esc(c) + '"' + (r.品类 === c ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('');
      var catSelect = '<select class="preview-input" data-manual-field="品类" data-manual-index="' + i + '">' +
        '<option value=""' + (!r.品类 ? ' selected' : '') + '>请选择</option>' + catOptions + '</select>';
      var statusCls = st.exists ? 'pill warn' : 'pill ok';
      html += '<tr>' +
        '<td>' + catSelect + '</td>' +
        '<td><input class="preview-input" data-manual-field="工厂" data-manual-index="' + i + '" value="' + esc(r.工厂) + '"></td>' +
        '<td><input class="preview-input mono" data-manual-field="订单号" data-manual-index="' + i + '" value="' + esc(r.订单号) + '"></td>' +
        '<td><input class="preview-input mono" data-manual-field="SKU编码" data-manual-index="' + i + '" value="' + esc(r.SKU编码) + '"></td>' +
        '<td><input class="preview-input" data-manual-field="产品名称" data-manual-index="' + i + '" value="' + esc(r.产品名称) + '"></td>' +
        '<td><input class="preview-input num" type="number" min="0" step="1" data-manual-field="下单数量" data-manual-index="' + i + '" value="' + esc(r.下单数量) + '"></td>' +
        '<td><span class="' + statusCls + '">' + esc(st.text) + '</span>；剩余 ' + num(st.afterRemain) + '</td>' +
        '<td><button type="button" class="preview-delete-btn" data-manual-delete="' + i + '">删除</button></td>' +
        '</tr>';
    });
    if (!manualRows.length) {
      html += '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:20px">点击下方「添加一行」开始手动录入</td></tr>';
    }
    html += '</tbody></table></div>';
    var noCatCount = manualRows.filter(function(r) { return !r.品类; }).length;
    var emptyRequired = manualRows.filter(function(r) { return !r.订单号 || !r.SKU编码 || !parseNumberLike(r.下单数量); }).length;
    var submitDisabled = !manualRows.length || noCatCount > 0 || emptyRequired > 0;
    var hint = '';
    if (noCatCount > 0) hint = '有 <strong>' + noCatCount + '</strong> 行未选择品类';
    else if (emptyRequired > 0) hint = '有 <strong>' + emptyRequired + '</strong> 行缺少订单号、SKU编码或下单数量';
    else hint = '确认后同一 SKU 会自动追加到已有库存';
    html += '<div class="update-bar">' +
      '<button type="button" class="btn-primary" id="addManualRowBtn" style="background:var(--bg2);color:var(--ink);box-shadow:none;border:1px solid var(--rule)">+ 添加一行</button>' +
      '<button type="button" class="btn-primary" id="applyManualBtn"' + (submitDisabled ? ' disabled' : '') + '>确认提交</button>' +
      '<button type="button" id="clearManualBtn">清空全部</button>' +
      '<span class="hint">' + hint + '</span>' +
      '</div>';
    container.innerHTML = html;
    bindManualEvents();
  }

  function bindManualEvents() {
    var container = document.getElementById('manualEntryContainer');
    if (!container) return;
    container.querySelectorAll('[data-manual-field]').forEach(function(input) {
      input.addEventListener('change', function() {
        var idx = parseInt(input.getAttribute('data-manual-index'), 10);
        var field = input.getAttribute('data-manual-field');
        if (!manualRows[idx]) return;
        manualRows[idx][field] = field === '下单数量' ? parseNumberLike(input.value) : input.value.trim();
        renderManualEntry();
      });
    });
    container.querySelectorAll('[data-manual-delete]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var idx = parseInt(btn.getAttribute('data-manual-delete'), 10);
        manualRows.splice(idx, 1);
        renderManualEntry();
      });
    });
    var addBtn = document.getElementById('addManualRowBtn');
    if (addBtn) addBtn.addEventListener('click', function() {
      manualRows.push(emptyManualRow());
      renderManualEntry();
    });
    var applyBtn = document.getElementById('applyManualBtn');
    if (applyBtn) applyBtn.addEventListener('click', applyManualUpdate);
    var clearBtn = document.getElementById('clearManualBtn');
    if (clearBtn) clearBtn.addEventListener('click', function() {
      manualRows = [];
      renderManualEntry();
    });
  }

  function applyManualUpdate() {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) return;
    var validRows = manualRows.filter(function(r) {
      return r.品类 && r.订单号 && r.SKU编码 && parseNumberLike(r.下单数量) > 0;
    });
    if (!validRows.length) {
      showManualPreview('error', '没有有效的录入行，请检查品类、订单号、SKU编码和下单数量是否填写完整。');
      return;
    }
    var existingMap = {};
    data.rows.forEach(function(r, i) {
      var key = r.品类 + '|' + r.订单号 + '|' + r.SKU编码;
      if (existingMap[key] === undefined) existingMap[key] = i;
    });
    var grouped = {};
    validRows.forEach(function(o) {
      var key = o.品类 + '|' + o.订单号 + '|' + o.SKU编码;
      if (!grouped[key]) grouped[key] = { 品类: o.品类, 订单号: o.订单号, SKU编码: o.SKU编码, 产品名称: o.产品名称, 工厂: o.工厂, 数量: 0, 行数: 0 };
      grouped[key].数量 += parseNumberLike(o.下单数量);
      grouped[key].行数++;
      if (o.产品名称 && !grouped[key].产品名称) grouped[key].产品名称 = o.产品名称;
    });
    var addedCount = 0, appendedCount = 0;
    Object.values(grouped).forEach(function(g) {
      var key = g.品类 + '|' + g.订单号 + '|' + g.SKU编码;
      if (existingMap[key] !== undefined) {
        data.rows[existingMap[key]].工厂总订单 += g.数量;
        data.rows[existingMap[key]].订单原始行数 = (data.rows[existingMap[key]].订单原始行数 || 0) + g.行数;
        if (g.产品名称 && !data.rows[existingMap[key]].产品名称) data.rows[existingMap[key]].产品名称 = g.产品名称;
        appendedCount++;
      } else {
        data.rows.push({
          品类: g.品类,
          工厂: g.工厂 || '小松',
          订单号: g.订单号,
          订单日期: '',
          SKU编码: g.SKU编码,
          型号: g.SKU编码,
          产品名称: g.产品名称,
          品名: g.产品名称,
          客户: '',
          抬头: '',
          单位: '',
          单价: 0,
          总金额: 0,
          工厂总订单: g.数量,
          已发货数量: 0,
          工厂剩余数量: g.数量,
          发货进度: 0,
          状态: '待发货',
          出货次数: 0,
          最晚发货: '',
          出货去向: '',
          订单原始行数: g.行数
        });
        addedCount++;
      }
    });
    data.meta.orderSource = '手动录入';
    data.meta.orderRows = Number(data.meta.orderRows || 0) + validRows.length;
    data.meta.generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    rebuildSummaries(data);
    var saved = window.LAIKE_STORAGE && window.LAIKE_STORAGE.save && window.LAIKE_STORAGE.save(false);
    window.LAIKE_APP.refresh();
    manualRows = [];
    renderManualEntry();
    showManualPreview('success', '<div class="preview-header"><h3>手动录入完成，待一键保存</h3><p>已将手动录入的订单数据更新到库存：新增 <strong>' + addedCount + '</strong> 个 SKU，追加 <strong>' + appendedCount + '</strong> 个已有 SKU。工厂总订单 <strong>' + num(data.summary.工厂总订单) + '</strong>，已发货 <strong>' + num(data.summary.已发货数量) + '</strong>，工厂剩余 <strong>' + num(data.summary.工厂剩余数量) + '</strong>。' + (saved ? '当前浏览器已暂存，请点击下方"一键保存"。' : '注意：本地暂存失败，请不要关闭页面。') + '</p></div>');
    setSaveStatus('已有手动录入更新，待一键保存', 'bad');
    setTimeout(function() {
      var el = document.getElementById('manualUploadPreview');
      if (el) { el.style.display = 'none'; el.innerHTML = ''; }
    }, 5000);
  }

  function showManualPreview(type, html) {
    var el = document.getElementById('manualUploadPreview');
    if (!el) return;
    el.style.display = 'block';
    el.className = 'upload-preview ' + (type === 'error' ? 'preview-error' : type === 'success' ? 'preview-success' : '');
    el.innerHTML = html;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ===== 单价核对补录功能 ===== */
  function showPriceVerifyPreview(type, message) {
    var el = document.getElementById('priceVerifyPreview');
    if (!el) return;
    el.style.display = 'block';
    el.className = 'upload-preview ' + (type === 'error' ? 'preview-error' : type === 'success' ? 'preview-success' : '');
    el.innerHTML = '<div class="preview-header">' + message + '</div>';
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* 专门识别单价核对模版：A=订单号 B=SKU型号 C=产品名称及型号 D=规格 E=单位 F=成本 */
  function detectPriceVerifyCols(headers) {
    var cols = {};
    cols.orderNo = findCol(headers, ['订单号', '销售订单号', 'IBOC', '预订单']);
    cols.id = findCol(headers, ['ID', 'ID号', '商品ID', '产品ID', '货品ID', '物料ID']);
    cols.sku = findCol(headers, ['SKU型号', 'SKU', 'SKU编码', 'GY号', 'GY', '型号', '匹配型号']);
    cols.product = findCol(headers, ['产品名称及型号', '品名', '产品名称', '货品名称', '货品', '产品']);
    cols.spec = findCol(headers, ['规格', '规格型号', '包装规格']);
    cols.unit = findCol(headers, ['单位']);
    cols.cost = findCol(headers, ['成本', '单价', '含税运单价', '含税单价', '无税单价', '不含税单价', '价格', '成本单价']);
    /* 如果表头匹配不到，按列位置兜底：A=0 B=1 C=2 D=3 E=4 F=5 */
    if (cols.orderNo === -1 && headers.length >= 1) cols.orderNo = 0;
    if (cols.sku === -1 && headers.length >= 2) cols.sku = 1;
    if (cols.product === -1 && headers.length >= 3) cols.product = 2;
    if (cols.spec === -1 && headers.length >= 4) cols.spec = 3;
    if (cols.unit === -1 && headers.length >= 5) cols.unit = 4;
    if (cols.cost === -1 && headers.length >= 6) cols.cost = 5;
    return cols;
  }

  function handlePriceVerifyFile(file) {
    parseExcel(file, function(err, rows) {
      if (err) { showPriceVerifyPreview('error', '<h3>文件解析失败</h3><p>' + esc(err.message) + '</p>'); return; }
      if (rows.length < 2) { showPriceVerifyPreview('error', '<h3>无数据</h3><p>文件没有数据行</p>'); return; }
      /* 第一行就是表头 */
      var headers = (rows[0] || []).map(function(h) { return String(h || '').trim(); });
      var cols = detectPriceVerifyCols(headers);
      var missing = [];
      if (cols.orderNo === -1) missing.push('订单号(A列)');
      if (cols.sku === -1) missing.push('SKU型号(B列)');
      if (cols.cost === -1) missing.push('成本(F列)');
      if (missing.length) {
        showPriceVerifyPreview('error', '<h3>缺少必要列</h3><p>缺少：' + missing.join('、') + '。检测到的表头：' + esc(headers.join('、')) + '</p>');
        return;
      }
      var parsed = [];
      for (var i = 1; i < rows.length; i++) {
        var r = rows[i];
        if (!r || r.length === 0) continue;
        var orderNo = trimOrderNoSuffix(String(r[cols.orderNo] || '').trim());
        var idNo = cols.id >= 0 ? String(r[cols.id] || '').trim() : '';
        var sku = String(r[cols.sku] || '').trim();
        var cost = cols.cost >= 0 ? parseNumberLike(r[cols.cost]) : 0;
        var product = cols.product >= 0 ? String(r[cols.product] || '').trim() : '';
        var spec = cols.spec >= 0 ? String(r[cols.spec] || '').trim() : '';
        var unit = cols.unit >= 0 ? String(r[cols.unit] || '').trim() : '';
        if (!orderNo && !idNo && !sku && !cost) continue;
        if (!cost) continue;
        parsed.push({
          订单号: orderNo,
          ID: idNo,
          SKU编码: sku,
          产品名称: product,
          规格: spec,
          单位: unit,
          成本: cost
        });
      }
      if (!parsed.length) {
        showPriceVerifyPreview('error', '<h3>未识别到有效数据</h3><p>没有找到含成本的行</p>');
        return;
      }
      /* 按 订单号 + SKU编码 精确匹配现有数据 */
      var data = window.LAIKE_DASHBOARD_DATA;
      state.priceVerifyRows = parsed.map(function(p) {
        var matched = false;
        var existingRow = null;
        for (var j = 0; j < data.rows.length; j++) {
          var rr = data.rows[j];
          if (String(rr.订单号) !== String(p.订单号)) continue;
          var rid = String(rr.ID || '').trim();
          var hit = p.ID ? (rid ? rid === String(p.ID) : String(rr.SKU编码) === String(p.SKU编码)) : (String(rr.SKU编码) === String(p.SKU编码));
          if (hit) { matched = true; existingRow = rr; break; }
        }
        return {
          订单号: p.订单号,
          ID: p.ID,
          SKU编码: p.SKU编码,
          产品名称: p.产品名称 || (existingRow ? existingRow.产品名称 : ''),
          规格: p.规格,
          单位: p.单位,
          品类: existingRow ? existingRow.品类 : '',
          原单价: existingRow ? Number(existingRow.单价 || 0) : 0,
          新成本: p.成本,
          工厂剩余数量: existingRow ? Number(existingRow.工厂剩余数量 || 0) : 0,
          matched: matched
        };
      });
      state.priceVerifyFileName = file.name;
      renderPriceVerifyPreview();
    });
  }

  function renderPriceVerifyPreview() {
    var rows = state.priceVerifyRows || [];
    var matchedCount = rows.filter(function(r) { return r.matched; }).length;
    var unmatchedCount = rows.length - matchedCount;
    var willUpdateCount = rows.filter(function(r) { return r.matched && r.新成本 > 0; }).length;
    var html = '<div class="preview-header">' +
      '<h3>单价核对结果</h3>' +
      '<p>文件：<strong>' + esc(state.priceVerifyFileName || '') + '</strong>；共识别 <strong>' + rows.length + '</strong> 行，匹配 <strong>' + matchedCount + '</strong> 行，未匹配 <strong>' + unmatchedCount + '</strong> 行。确认后将<strong style="color:var(--accent)">只更新单价（成本）</strong>，不修改任何库存数量。</p>' +
      '</div>';
    if (rows.length) {
      html += '<div class="table-wrap" style="max-height:400px"><table><thead><tr>' +
        '<th>品类</th><th>订单号</th><th>ID号</th><th>GY型号</th><th>产品名称</th><th>规格</th><th>单位</th><th>工厂剩余</th><th>原单价</th><th>成本(新单价)</th><th>更新后余额</th><th>状态</th>' +
        '</tr></thead><tbody>';
      rows.forEach(function(r, i) {
        var changed = r.matched && r.新成本 > 0 && r.新成本 !== r.原单价;
        var newBalance = r.matched ? r.工厂剩余数量 * r.新成本 : 0;
        html += '<tr>' +
          '<td>' + esc(r.品类) + '</td>' +
          '<td><input class="preview-input mono" data-pv-field="订单号" data-pv-index="' + i + '" value="' + esc(r.订单号) + '"></td>' +
          '<td><input class="preview-input mono" data-pv-field="ID" data-pv-index="' + i + '" value="' + esc(r.ID) + '"></td>' +
          '<td><input class="preview-input mono" data-pv-field="SKU编码" data-pv-index="' + i + '" value="' + esc(r.SKU编码) + '"></td>' +
          '<td>' + esc(r.产品名称) + '</td>' +
          '<td>' + esc(r.规格) + '</td>' +
          '<td>' + esc(r.单位) + '</td>' +
          '<td class="num">' + num(r.工厂剩余数量) + '</td>' +
          '<td class="num">' + money(r.原单价) + '</td>' +
          '<td><input class="preview-input num" type="number" min="0" step="0.01" data-pv-field="新成本" data-pv-index="' + i + '" value="' + esc(r.新成本) + '"></td>' +
          '<td class="num" style="color:var(--accent);font-weight:700">¥' + money(newBalance) + '</td>' +
          '<td>' + (r.matched ? (changed ? '<span class="pill warn">将更新</span>' : '<span class="pill ok">已一致</span>') : '<span class="pill bad">未匹配</span>') + '</td>' +
        '</tr>';
      });
      html += '</tbody></table></div>';
      if (willUpdateCount > 0) {
        var totalNewBalance = rows.filter(function(r) { return r.matched && r.新成本 > 0; }).reduce(function(s, r) { return s + r.工厂剩余数量 * r.新成本; }, 0);
        html += '<div style="margin-top:12px;text-align:center">' +
          '<p style="margin-bottom:8px">本次匹配行更新后预计余额合计：<strong style="color:var(--accent);font-size:16px">¥' + money(totalNewBalance) + '</strong></p>' +
          '<button type="button" class="btn-primary" id="confirmPriceVerifyBtn">确认更新单价（仅更新 ' + willUpdateCount + ' 行的单价，不修改数量）</button>' +
          ' <button type="button" class="btn-secondary" id="cancelPriceVerifyBtn">取消</button>' +
          '</div>';
      }
    } else {
      html += '<p>没有识别到有效数据。</p>';
    }
    var el = document.getElementById('priceVerifyPreview');
    if (el) {
      el.style.display = 'block';
      el.className = 'upload-preview';
      el.innerHTML = html;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    var confirmBtn = document.getElementById('confirmPriceVerifyBtn');
    if (confirmBtn) confirmBtn.addEventListener('click', submitPriceVerify);
    var cancelBtn = document.getElementById('cancelPriceVerifyBtn');
    if (cancelBtn) cancelBtn.addEventListener('click', function() {
      var el = document.getElementById('priceVerifyPreview');
      if (el) { el.style.display = 'none'; el.innerHTML = ''; }
      state.priceVerifyRows = [];
    });
    document.querySelectorAll('[data-pv-field]').forEach(function(input) {
      input.addEventListener('change', function() {
        var idx = parseInt(this.getAttribute('data-pv-index'), 10);
        var field = this.getAttribute('data-pv-field');
        if (state.priceVerifyRows[idx]) {
          if (field === '新成本') {
            state.priceVerifyRows[idx][field] = parseNumberLike(this.value);
          } else {
            state.priceVerifyRows[idx][field] = this.value;
          }
          renderPriceVerifyPreview();
        }
      });
    });
  }

  function submitPriceVerify() {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) return;
    var rows = state.priceVerifyRows || [];
    var updatedCount = 0;
    try {
      var old = localStorage.getItem('laike_inventory_dashboard_saved_data_v1_empty');
      if (old) localStorage.setItem('laike_inventory_dashboard_backup_v1_empty', old);
    } catch (e) {}
    rows.forEach(function(pv) {
      if (!pv.matched || !pv.新成本) return;
      for (var i = 0; i < data.rows.length; i++) {
        var r = data.rows[i];
        if (String(r.订单号) !== String(pv.订单号)) continue;
        var rid = String(r.ID || '').trim();
        var hit = pv.ID ? (rid ? rid === String(pv.ID) : String(r.SKU编码) === String(pv.SKU编码)) : (String(r.SKU编码) === String(pv.SKU编码));
        if (hit) {
          r.单价 = pv.新成本;
          if (pv.ID && !rid) r.ID = pv.ID;
          updatedCount++;
          break;
        }
      }
    });
    rebuildSummaries(data);
    var saved = window.LAIKE_STORAGE && window.LAIKE_STORAGE.save && window.LAIKE_STORAGE.save(false);
    window.LAIKE_APP.refresh();
    var el = document.getElementById('priceVerifyPreview');
    if (el) { el.style.display = 'none'; el.innerHTML = ''; }
    state.priceVerifyRows = [];
    var totalBalance = data.summary.剩余库存余额 || 0;
    showPreview('success', '<div class="preview-header"><h3>单价核对完成</h3><p>已更新 <strong>' + updatedCount + '</strong> 个SKU行的单价（成本）数据。库存数量未做任何修改。当前剩余库存余额：<strong>¥' + money(totalBalance) + '</strong>。' + (saved ? '已暂存，请点击下方"一键保存"。' : '') + '</p></div>');
    setSaveStatus('单价已更新，待一键保存', 'bad');
    setTimeout(function() {
      var el = document.getElementById('uploadPreview');
      if (el) { el.style.display = 'none'; el.innerHTML = ''; }
    }, 8000);
  }

  function init() {
    var shipInput = document.getElementById('shipFileInput');
    var orderInput = document.getElementById('orderFileInput');
    var shipDrop = document.getElementById('shipDropZone');
    var orderDrop = document.getElementById('orderDropZone');
    var oneClickSaveBtn = document.getElementById('oneClickSaveBtn');

    if (shipInput) {
      shipInput.addEventListener('change', function(e) {
        if (e.target.files.length) {
          state.shipFileName = e.target.files[0].name;
          handleShipFile(e.target.files[0]);
        }
      });
    }
    if (orderInput) {
      orderInput.addEventListener('change', function(e) {
        if (e.target.files.length) {
          state.orderFileName = e.target.files[0].name;
          handleOrderFile(e.target.files[0]);
        }
      });
    }
    if (shipDrop) {
      setupDragDrop(shipDrop, shipInput, function(file) {
        state.shipFileName = file.name;
        handleShipFile(file);
      });
    }
    if (orderDrop) {
      setupDragDrop(orderDrop, orderInput, function(file) {
        state.orderFileName = file.name;
        handleOrderFile(file);
      });
    }
    if (oneClickSaveBtn) oneClickSaveBtn.addEventListener('click', oneClickSave);
    var pvInput = document.getElementById('priceVerifyInput');
    var pvDrop = document.getElementById('priceVerifyZone');
    if (pvInput) {
      pvInput.addEventListener('change', function(e) {
        if (e.target.files.length) handlePriceVerifyFile(e.target.files[0]);
      });
    }
    if (pvDrop) {
      setupDragDrop(pvDrop, pvInput, function(file) { handlePriceVerifyFile(file); });
    }
    var undoBtn = document.getElementById('undoBtn');
    if (undoBtn) undoBtn.addEventListener('click', function() {
      if (!window.LAIKE_STORAGE || !window.LAIKE_STORAGE.hasBackup || !window.LAIKE_STORAGE.hasBackup()) {
        setSaveStatus('没有可恢复的上一步数据', 'bad');
        return;
      }
      if (!confirm('确定恢复到上一步数据？当前未保存的更改将丢失。')) return;
      var ok = window.LAIKE_STORAGE.undo();
      if (ok) {
        setSaveStatus('已恢复到上一步，正在刷新页面...', 'ok');
        setTimeout(function() { location.reload(); }, 600);
      } else {
        setSaveStatus('恢复失败，请重试', 'bad');
      }
    });
    var verifyBtn = document.getElementById('verifyAmountBtn');
    if (verifyBtn) verifyBtn.addEventListener('click', verifyAmount);
    renderManualEntry();
  }

  function deleteOrder(orderNo, category) {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) return;
    var matchRows = data.rows.filter(function(r) { return r.订单号 === orderNo; });
    if (!matchRows.length) {
      alert('未找到订单：' + orderNo);
      return;
    }
    if (!confirm('确定删除整张订单？\n订单号：' + orderNo + '\n包含 ' + matchRows.length + ' 个SKU行\n该订单的所有库存数据将一并删除。')) return;
    /* 备份当前数据 */
    try {
      var old = localStorage.getItem('laike_inventory_dashboard_saved_data_v1_empty');
      if (old) localStorage.setItem('laike_inventory_dashboard_backup_v1_empty', old);
    } catch (e) {}
    /* 删除该订单的所有行 */
    data.rows = data.rows.filter(function(r) { return r.订单号 !== orderNo; });
    /* 重新计算汇总 */
    rebuildSummaries(data);
    /* 保存并刷新 */
    if (window.LAIKE_STORAGE && window.LAIKE_STORAGE.save) {
      window.LAIKE_STORAGE.save(false);
    }
    if (window.LAIKE_APP && window.LAIKE_APP.refresh) {
      window.LAIKE_APP.refresh();
    }
    setSaveStatus('已删除订单 ' + orderNo + '，数据已更新', 'ok');
  }

  window.LAIKE_UPLOAD = { deleteOrder: deleteOrder, editOrder: editOrder, rebuildSummaries: rebuildSummaries };

  /* 手动编辑订单号和订单总数（修复重复上传导致数量翻倍等问题） */
  function editOrder(orderNo, category) {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows) return;
    var matchRows = data.rows.filter(function(r) { return r.订单号 === orderNo; });
    if (!matchRows.length) {
      alert('未找到订单：' + orderNo);
      return;
    }
    var oldTotal = matchRows.reduce(function(s, r) { return s + Number(r.工厂总订单 || 0); }, 0);
    var shipped = matchRows.reduce(function(s, r) { return s + Number(r.已发货数量 || 0); }, 0);
    var skuCount = matchRows.length;
    /* 弹出编辑框 */
    var newOrderNo = window.prompt(
      '【编辑订单号】\n' +
      '当前订单号：' + orderNo + '\n' +
      'SKU行数：' + skuCount + ' 行\n' +
      '已发货数量：' + shipped + '\n' +
      '当前订单总数：' + oldTotal + '\n\n' +
      '请输入新的订单号（如不需要改，保持原样直接确定）：',
      orderNo
    );
    if (newOrderNo === null) return; /* 用户取消 */
    newOrderNo = newOrderNo.trim();
    if (!newOrderNo) { alert('订单号不能为空'); return; }
    var newTotalStr = window.prompt(
      '【编辑订单总数】\n' +
      '订单号：' + newOrderNo + '\n' +
      'SKU行数：' + skuCount + ' 行\n' +
      '已发货数量：' + shipped + '（不会改动）\n' +
      '当前订单总数：' + oldTotal + '\n\n' +
      '请输入新的订单总数（如因重复上传导致翻倍，输入正确数值即可；不需要改直接确定）：',
      String(oldTotal)
    );
    if (newTotalStr === null) return; /* 用户取消 */
    var newTotal = Number(newTotalStr.trim());
    if (isNaN(newTotal) || newTotal < 0) { alert('订单总数必须是≥0的数字'); return; }
    /* 没有任何改动 */
    if (newOrderNo === orderNo && newTotal === oldTotal) {
      alert('未做任何修改');
      return;
    }
    /* 二次确认 */
    var changes = [];
    if (newOrderNo !== orderNo) changes.push('订单号：' + orderNo + ' → ' + newOrderNo);
    if (newTotal !== oldTotal) changes.push('订单总数：' + oldTotal + ' → ' + newTotal);
    if (!confirm('确认修改？\n' + changes.join('\n') + '\n\n（已发货数量 ' + shipped + ' 不变，工厂剩余数量会自动重算）')) return;
    /* 备份当前数据 */
    try {
      var old = localStorage.getItem('laike_inventory_dashboard_saved_data_v1_empty');
      if (old) localStorage.setItem('laike_inventory_dashboard_backup_v1_empty', old);
    } catch (e) {}
    /* 改订单号 */
    if (newOrderNo !== orderNo) {
      matchRows.forEach(function(r) { r.订单号 = newOrderNo; });
    }
    /* 改订单总数：按原比例分摊到各行；若原总和为0则平均分 */
    if (newTotal !== oldTotal) {
      if (oldTotal > 0) {
        var ratio = newTotal / oldTotal;
        var allocated = 0;
        matchRows.forEach(function(r, i) {
          if (i === matchRows.length - 1) {
            r.工厂总订单 = newTotal - allocated; /* 末行兜底，避免浮点误差 */
          } else {
            r.工厂总订单 = Math.round(Number(r.工厂总订单 || 0) * ratio);
            allocated += r.工厂总订单;
          }
        });
      } else {
        /* 原总和为0：平均分 */
        var per = Math.floor(newTotal / skuCount);
        var remainder = newTotal - per * skuCount;
        matchRows.forEach(function(r, i) {
          r.工厂总订单 = per + (i < remainder ? 1 : 0);
        });
      }
    }
    /* 重新计算汇总 */
    rebuildSummaries(data);
    /* 保存并刷新 */
    if (window.LAIKE_STORAGE && window.LAIKE_STORAGE.save) {
      window.LAIKE_STORAGE.save(false);
    }
    if (window.LAIKE_APP && window.LAIKE_APP.refresh) {
      window.LAIKE_APP.refresh();
    }
    setSaveStatus('已修改订单 ' + newOrderNo + '，数据已更新', 'ok');
  }

  /* 金额核对：列出每个订单/每个SKU行 Σ(数量×单价) vs 总金额 的差异 */
  function verifyAmount() {
    var data = window.LAIKE_DASHBOARD_DATA;
    if (!data || !data.rows || !data.rows.length) {
      alert('暂无订单数据，无法核对金额。');
      return;
    }
    var THRESH = 0.01; /* 差异阈值（元），避免浮点误差 */
    /* 行级核对：每个SKU 数量×单价 vs 总金额 */
    var rowDiff = [];
    data.rows.forEach(function(r) {
      var qty = Number(r.工厂总订单 || 0);
      var price = Number(r.单价 || 0);
      var total = Number(r.总金额 || 0);
      var calc = qty * price;
      var diff = total - calc;
      /* 价格或金额都为0时不报异常（说明该字段未上传），只在一边有值另一边为0时才标出 */
      var hasPrice = price > 0;
      var hasTotal = total > 0;
      if (Math.abs(diff) > THRESH && (hasPrice || hasTotal)) {
        rowDiff.push({
          订单号: r.订单号,
          SKU编码: r.SKU编码,
          产品名称: r.产品名称 || r.品名 || '',
          数量: qty,
          单价: price,
          应算金额: calc,
          登记总金额: total,
          差异: diff
        });
      }
    });
    /* 订单级核对：Σ(数量×单价) vs Σ(总金额) */
    var orderMap = {};
    data.rows.forEach(function(r) {
      var key = r.订单号;
      if (!orderMap[key]) orderMap[key] = { 订单号: key, calcSum: 0, totalSum: 0, qtySum: 0, rows: 0 };
      var o = orderMap[key];
      o.calcSum += Number(r.工厂总订单 || 0) * Number(r.单价 || 0);
      o.totalSum += Number(r.总金额 || 0);
      o.qtySum += Number(r.工厂总订单 || 0);
      o.rows++;
    });
    var orderDiff = [];
    Object.values(orderMap).forEach(function(o) {
      var diff = o.totalSum - o.calcSum;
      if (Math.abs(diff) > THRESH) {
        orderDiff.push({
          订单号: o.订单号,
          数量合计: o.qtySum,
          SKU行数: o.rows,
          应算总额: o.calcSum,
          登记总额: o.totalSum,
          差异: diff
        });
      }
    });
    /* 构建浮层 */
    var old = document.getElementById('amountVerifyModal');
    if (old) old.parentNode.removeChild(old);
    var overlay = document.createElement('div');
    overlay.id = 'amountVerifyModal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px;';
    var card = document.createElement('div');
    card.style.cssText = 'background:#fff;border-radius:14px;max-width:1100px;width:100%;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,0.3);';
    var head = document.createElement('div');
    head.style.cssText = 'padding:18px 24px;border-bottom:1px solid #eee;display:flex;align-items:center;justify-content:space-between;';
    var allOk = !rowDiff.length && !orderDiff.length;
    head.innerHTML = '<div><h3 style="margin:0;color:#333;font-size:18px;">🔍 金额核对结果</h3><p style="margin:4px 0 0;color:#888;font-size:13px;">' + (allOk ? '全部一致，未发现差异。' : ('共发现 ' + orderDiff.length + ' 个订单级差异、' + rowDiff.length + ' 个SKU行级差异。')) + '</p></div>';
    var closeBtn = document.createElement('button');
    closeBtn.textContent = '✕ 关闭';
    closeBtn.style.cssText = 'background:#666;color:#fff;border:none;padding:8px 18px;border-radius:8px;cursor:pointer;font-size:14px;';
    closeBtn.onclick = function() { overlay.parentNode.removeChild(overlay); };
    head.appendChild(closeBtn);
    overlay.onclick = function(e) { if (e.target === overlay) overlay.parentNode.removeChild(overlay); };
    card.appendChild(head);
    var body = document.createElement('div');
    body.style.cssText = 'padding:18px 24px;overflow-y:auto;flex:1;';
    var html = '';
    if (allOk) {
      html += '<div style="text-align:center;padding:48px 20px;color:#2e7d32;font-size:16px;"><div style="font-size:48px;margin-bottom:12px;">✅</div>所有订单的 Σ(数量×单价) 与 登记总金额 完全一致，无需排查。</div>';
    } else {
      /* 订单级差异表 */
      if (orderDiff.length) {
        html += '<h4 style="margin:0 0 10px;color:#c62828;">一、订单级差异（Σ数量×单价 ≠ Σ登记总金额）</h4>';
        html += '<div class="table-wrap" style="max-height:240px;margin-bottom:24px;"><table style="width:100%;border-collapse:collapse;font-size:13px;"><thead><tr style="background:#f5f5f5;">' +
          '<th style="padding:8px 10px;text-align:left;border:1px solid #ddd;">订单号</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">数量合计</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">SKU行数</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">应算总额(Σ数量×单价)</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">登记总额</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">差异</th>' +
          '</tr></thead><tbody>';
        orderDiff.forEach(function(o) {
          var cls = o.差异 > 0 ? 'color:#2e7d32;' : 'color:#c62828;font-weight:700;';
          html += '<tr>' +
            '<td style="padding:8px 10px;border:1px solid #ddd;font-family:monospace;">' + esc(o.订单号) + '</td>' +
            '<td style="padding:8px 10px;border:1px solid #ddd;text-align:right;">' + num(o.数量合计) + '</td>' +
            '<td style="padding:8px 10px;border:1px solid #ddd;text-align:right;">' + num(o.SKU行数) + '</td>' +
            '<td style="padding:8px 10px;border:1px solid #ddd;text-align:right;">¥' + money(o.应算总额) + '</td>' +
            '<td style="padding:8px 10px;border:1px solid #ddd;text-align:right;">¥' + money(o.登记总额) + '</td>' +
            '<td style="padding:8px 10px;border:1px solid #ddd;text-align:right;' + cls + '">' + (o.差异 > 0 ? '+' : '') + money(o.差异) + '</td>' +
            '</tr>';
        });
        html += '</tbody></table></div>';
        html += '<p style="color:#888;font-size:12px;margin:0 0 18px;">提示：差异为正=登记金额大于应算金额（可能单价读低或总金额含税）；差异为负=登记金额小于应算金额。</p>';
      }
      /* 行级差异明细表 */
      if (rowDiff.length) {
        html += '<h4 style="margin:0 0 10px;color:#c62828;">二、SKU行级差异明细（数量×单价 ≠ 登记总金额）</h4>';
        html += '<div class="table-wrap" style="max-height:360px;"><table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f5f5f5;">' +
          '<th style="padding:8px 10px;text-align:left;border:1px solid #ddd;">订单号</th>' +
          '<th style="padding:8px 10px;text-align:left;border:1px solid #ddd;">SKU编码</th>' +
          '<th style="padding:8px 10px;text-align:left;border:1px solid #ddd;">产品名称</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">数量</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">单价</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">应算(数量×单价)</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">登记总金额</th>' +
          '<th style="padding:8px 10px;text-align:right;border:1px solid #ddd;">差异</th>' +
          '</tr></thead><tbody>';
        rowDiff.forEach(function(r) {
          var cls = r.差异 > 0 ? 'color:#2e7d32;' : 'color:#c62828;font-weight:700;';
          html += '<tr>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;font-family:monospace;">' + esc(r.订单号) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;font-family:monospace;">' + esc(r.SKU编码) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;">' + esc(r.产品名称) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">' + num(r.数量) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">' + money(r.单价) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">¥' + money(r.应算金额) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">¥' + money(r.登记总金额) + '</td>' +
            '<td style="padding:6px 10px;border:1px solid #ddd;text-align:right;' + cls + '">' + (r.差异 > 0 ? '+' : '') + money(r.差异) + '</td>' +
            '</tr>';
        });
        html += '</tbody></table></div>';
        html += '<p style="color:#888;font-size:12px;margin:8px 0 0;">排查建议：① 单价为0=上传订单表时未识别到单价列（检查原表列名）；② 差异为整数倍=可能重复上传累加；③ 差异含税差=含税/不含税口径不一致。</p>';
      }
    }
    body.innerHTML = html;
    card.appendChild(body);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }
  /* 暴露 state 引用，供 app.js 的顶部导出按钮读取当前预览（无需提交即可导出） */
  window.LAIKE_UPLOAD_STATE = state;

  function setupDragDrop(zone, input, handler) {
    zone.addEventListener('click', function() { input.click(); });
    zone.querySelectorAll('.upload-preview').forEach(function(preview) {
      preview.addEventListener('click', function(e) { e.stopPropagation(); });
    });
    zone.addEventListener('dragover', function(e) { e.preventDefault(); zone.classList.add('drag-over'); });
    zone.addEventListener('dragleave', function() { zone.classList.remove('drag-over'); });
    zone.addEventListener('drop', function(e) {
      e.preventDefault();
      zone.classList.remove('drag-over');
      if (e.dataTransfer.files.length) {
        input.files = e.dataTransfer.files;
        handler(e.dataTransfer.files[0]);
      }
    });
  }

  /* 页面加载后自动重建汇总数据，确保余额等新增字段已计算 */
  function autoRebuildOnLoad() {
    if (window.LAIKE_DASHBOARD_DATA && window.LAIKE_DASHBOARD_DATA.rows && window.LAIKE_DASHBOARD_DATA.rows.length) {
      rebuildSummaries(window.LAIKE_DASHBOARD_DATA);
      if (window.LAIKE_APP && window.LAIKE_APP.refresh) {
        window.LAIKE_APP.refresh();
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { autoRebuildOnLoad(); init(); });
  } else {
    autoRebuildOnLoad();
    init();
  }
})();
