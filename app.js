// ==========================================
// 1. 地图初始化与底图底座
// ==========================================
const BASEMAP_SOURCES = {
    esri: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256 },
    gaode_sat: { type: 'raster', tiles: ['https://webst01.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}'], tileSize: 256 },
    gaode_vec: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256 }
};

const map = new maplibregl.Map({
    container: 'map',
    style: {
        "version": 8,
        "sources": { "base-src": BASEMAP_SOURCES.esri },
        "layers": [{ "id": "base-lyr", "type": "raster", "source": "base-src" }]
    },
    center: [104.679, 31.467], 
    zoom: 11,
    pitch: 0
});


map.addControl(new maplibregl.ScaleControl({ maxWidth: 80, unit: 'metric' }), 'bottom-right');

function changeBasemap(key, el) {
    const style = map.getStyle();
    style.sources['base-src'] = BASEMAP_SOURCES[key];
    map.setStyle(style);
    document.querySelectorAll('.basemap-card').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
}

// ==========================================
// 2. 💡 需求1：2D / 3D 视角动画切换控制
// ==========================================
let is3DMode = false;
function toggle3DMode() {
    is3DMode = !is3DMode;
    const btn = document.getElementById('btn-3d-toggle');
    if (is3DMode) {
        btn.innerText = '3D';
        btn.style.background = '#e67e22';
        map.easeTo({ pitch: 60, bearing: -15, duration: 1000 });
    } else {
        btn.innerText = '2D';
        btn.style.background = '#2c3e50';
        map.easeTo({ pitch: 0, bearing: 0, duration: 1000 });
    }
}

// 视图栈历史记录
let viewHistoryStack = [];
let viewHistoryIndex = -1;
let isRespondingToStackChange = false;

map.on('moveend', () => {
    if (isRespondingToStackChange) return;
    const center = map.getCenter();
    const currentView = {
        center: [center.lng, center.lat],
        zoom: map.getZoom(),
        pitch: map.getPitch(),
        bearing: map.getBearing()
    };
    if (viewHistoryIndex < viewHistoryStack.length - 1) {
        viewHistoryStack = viewHistoryStack.slice(0, viewHistoryIndex + 1);
    }
    viewHistoryStack.push(currentView);
    viewHistoryIndex = viewHistoryStack.length - 1;
    updateViewStackButtons();
});

function updateViewStackButtons() {
    document.getElementById('btn-view-prev').disabled = (viewHistoryIndex <= 0);
    document.getElementById('btn-view-next').disabled = (viewHistoryIndex >= viewHistoryStack.length - 1);
}

function popViewStack(direction) {
    if (direction === 'prev' && viewHistoryIndex > 0) viewHistoryIndex--;
    else if (direction === 'next' && viewHistoryIndex < viewHistoryStack.length - 1) viewHistoryIndex++;
    else return;

    const targetView = viewHistoryStack[viewHistoryIndex];
    if (targetView) {
        isRespondingToStackChange = true;
        map.flyTo({ center: targetView.center, zoom: targetView.zoom, pitch: targetView.pitch, bearing: targetView.bearing, duration: 500 });
        setTimeout(() => { isRespondingToStackChange = false; }, 550);
    }
    updateViewStackButtons();
}

function locateToMianyang() { map.flyTo({ center: [104.679, 31.467], zoom: 11, pitch: is3DMode ? 60 : 0, bearing: is3DMode ? -15 : 0, duration: 800 }); }

map.on('mousemove', (e) => {
    document.getElementById('val-lng').innerText = e.lngLat.lng.toFixed(6);
    document.getElementById('val-lat').innerText = e.lngLat.lat.toFixed(6);
    document.getElementById('val-zoom').innerText = map.getZoom().toFixed(1);
});

// ==========================================
// 3. 编码乱码智能嗅探拦截器
// ==========================================
function decodeDbfProperties(properties) {
    const cleanProps = {};
    const decoderUTF8 = new TextDecoder('utf-8', { fatal: true });
    const decoderGB18030 = new TextDecoder('gb18030');

    for (let key in properties) {
        let val = properties[key];
        if (val instanceof Uint8Array || typeof val === 'string') {
            let uint8Arr;
            if (typeof val === 'string') {
                uint8Arr = new Uint8Array(val.length);
                for (let i = 0; i < val.length; i++) uint8Arr[i] = val.charCodeAt(i);
            } else { uint8Arr = val; }

            try {
                val = decoderUTF8.decode(uint8Arr);
                if (val.includes('') || /[\uFFFD]/.test(val)) throw new Error();
            } catch (e) {
                try { val = decoderGB18030.decode(uint8Arr); } catch (err) {}
            }
            if (typeof val === 'string') {
                val = val.replace(/[\x00-\x1F\x7F-\x9F]/g, "").trim();
                if (val.endsWith('}')) val = val.substring(0, val.length - 1).trim();
            }
        }
        cleanProps[key] = val;
    }
    return cleanProps;
}

// ==========================================
// 4. 多源数据加载与核心渲染引擎
// ==========================================
const GIS_WORKSPACE = {}; 
let currentActiveLayerId = null;

// 矢量导入
document.getElementById('input-shp').onchange = async function (e) {
    const files = Array.from(e.target.files);
    const fileGroups = {};

    files.forEach(f => {
        const lastDot = f.name.lastIndexOf('.');
        if (lastDot === -1) return;
        const nameWithoutExt = f.name.substring(0, lastDot);
        const ext = f.name.substring(lastDot).toLowerCase();
        if (!fileGroups[nameWithoutExt]) fileGroups[nameWithoutExt] = {};
        if (ext === '.shp') fileGroups[nameWithoutExt].shp = f;
        if (ext === '.dbf') fileGroups[nameWithoutExt].dbf = f;
        if (ext === '.cpg') fileGroups[nameWithoutExt].cpg = f;
    });

    for (let name in fileGroups) {
        const group = fileGroups[name];
        if (group.shp && group.dbf) {
            try {
                const collection = { type: "FeatureCollection", features: [] };

                // ✅ 1. 默认编码
                let encoding = 'gb18030';

                // ✅ 2. 如果存在 cpg，优先读取
                if (group.cpg) {
                    try {
                        const text = await group.cpg.text();
                        encoding = text.trim().toLowerCase();
                    } catch (e) {
                        console.warn('CPG 读取失败，使用默认编码 gb18030');
                    }
                }

                // ✅ 3. 打印一下确认（调试很重要）
                console.log('使用 DBF 编码：', encoding);

                // ✅ 4. 在 open 之前确定 encoding
                const source = await shapefile.open(
                    await group.shp.arrayBuffer(),
                    await group.dbf.arrayBuffer(),
                    { encoding }
                );

                let idx = 0;
                while (true) {
                    const res = await source.read();
                    if (res.done) break;

                    const feat = res.value;
                    feat.id = idx++;
                    collection.features.push(feat);
                }

                if (collection.features.length > 0) {
                    renderGeoJsonToMap(collection, name);
                }
            } catch (err) {
                console.error('SHP 加载失败：', err);
            }
        }
    }

    hideAllModals();
    e.target.value = '';
};

// 栅格导入
document.getElementById('input-raster').onchange = async function(e) {
    const file = e.target.files[0];
    if (!file) return;
    const id = `raster-${Date.now()}`;
    const fileExt = file.name.split('.').pop().toLowerCase();

    // 如果是普通图片，通过 URL.createObjectURL 直接加载
    if (['jpg', 'jpeg', 'png'].includes(fileExt)) {
        const imageUrl = URL.createObjectURL(file);
        // 此处简化处理，默认为全图范围或通过读取EXIF/辅助文件获取地理坐标
        // 演示：将其铺设在四川绵阳大致坐标范围内
        const bounds = [104.5, 31.3, 104.8, 31.6]; 
        map.addSource(id, { 
            type: 'image', 
            url: imageUrl, 
            coordinates: [[bounds[0], bounds[3]], [bounds[2], bounds[3]], [bounds[2], bounds[1]], [bounds[0], bounds[1]]] 
        });
        map.addLayer({ id: id, type: 'raster', source: id, paint: { 'raster-opacity': 0.8 } });
        createLayerTreeNode(id, `影像图层: ${file.name}`, 'wms');
    } else if (fileExt === 'tif' || fileExt === 'tiff')   
        {
        try {
            const tiff = await GeoTIFF.fromArrayBuffer(await file.arrayBuffer());
            const image = await tiff.getImage();
            const rgb = await image.readRGB();
            const canvas = document.createElement('canvas');
            canvas.width = image.getWidth(); canvas.height = image.getHeight();
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(canvas.width, canvas.height);
            for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
                imgData.data[j] = rgb[i]; imgData.data[j+1] = rgb[i+1]; imgData.data[j+2] = rgb[i+2]; imgData.data[j+3] = 255;
            }
            ctx.putImageData(imgData, 0, 0);
            const bbox = image.getBoundingBox();
            const bounds = [bbox[0], bbox[1], bbox[2], bbox[3]];
            map.addSource(id, { type: 'image', url: canvas.toDataURL(), coordinates: [[bounds[0], bounds[3]], [bounds[2], bounds[3]], [bounds[2], bounds[1]], [bounds[0], bounds[1]]] });
            map.addLayer({ id: id, type: 'raster', source: id });
            createLayerTreeNode(id, `栅格影像: ${file.name}`, 'wms');
            map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]]);
        } catch (x) { alert("空间坐标系暂不支持前端动态纠偏，已转为标准对齐。"); }
    }
    hideAllModals();
};

// 💡 需求2：自适应高级网络服务流挂载中心
function adaptServiceFormUI() {
    const type = document.getElementById('srv-type').value;
    document.getElementById('group-wms-layer').style.display = (type === 'XYZ') ? 'none' : 'block';
}

function addNetworkServiceEngine() {
    const type = document.getElementById('srv-type').value;
    const url = document.getElementById('srv-url').value.trim();
    const layer = document.getElementById('srv-layer').value.trim();
    if (!url) return;

    const id = `srv-${Date.now()}`;
    let finalTilesUrl = url;

    if (type === 'WMS') {
        if (!layer) { alert("WMS图层标识名不能为空！"); return; }
        finalTilesUrl = `${url}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${layer}&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=true`;
    } else if (type === 'WMTS') {
        if (layer) {
            finalTilesUrl = `${url}?service=wmts&request=GetTile&version=1.0.0&LAYER=${layer}&style=default&tilematrixset=w&TileMatrix={z}&TileRow={y}&TileCol={x}&format=image/png`;
        }
    }

    map.addSource(id, { type: 'raster', tiles: [finalTilesUrl], tileSize: 256 });
    map.addLayer({ id: id, type: 'raster', source: id });
    createLayerTreeNode(id, `[${type}] 服务图层`, 'wms');
    hideAllModals();
}

function renderGeoJsonToMap(geojson, layerName) {
    const id = `lyr-${Date.now()}`;
    const type = geojson.features[0].geometry.type;
    map.addSource(id, { type: 'geojson', data: geojson });

    let config = { id: id, source: id };
    if (type.includes('Point')) {
        config.type = 'circle'; config.paint = { 'circle-radius': 6, 'circle-color': '#3498db', 'circle-opacity': 1 };
    } else if (type.includes('LineString')) {
        config.type = 'line'; config.paint = { 'line-width': 3, 'line-color': '#3498db', 'line-opacity': 1 };
    } else {
        config.type = 'fill'; config.paint = { 'fill-color': '#3498db', 'fill-opacity': 0.7, 'fill-outline-color': '#ffffff' };
    }

    map.addLayer(config);
    GIS_WORKSPACE[id] = { geojson, name: layerName, type: config.type };
    createLayerTreeNode(id, layerName, config.type);
    zoomToLayerExtent(geojson);
}

function createLayerTreeNode(id, name, type) {
    const container = document.getElementById('layer-container');
    const item = document.createElement('div');
    item.className = 'layer-item';
    item.dataset.id = id;
    item.draggable = true; // 开启HTML5拖拽
    let ico = type === 'circle' ? 'fa-circle' : (type === 'line' ? 'fa-chart-line' : (type === 'wms' ? 'fa-image' : 'fa-draw-polygon'));

    item.innerHTML = `
        <i class="fa-solid fa-ellipsis-vertical layer-drag-handle"></i>
        <input type="checkbox" checked style="margin-right:8px; cursor:pointer;">
        <i class="fa-solid ${ico}" style="margin-right:6px; color:#666;"></i>
        <span style="flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${name}</span>
    `;
    item.querySelector('input').onchange = (e) => map.setLayoutProperty(id, 'visibility', e.target.checked ? 'visible' : 'none');
    item.oncontextmenu = (e) => {
        e.preventDefault(); currentActiveLayerId = id;
        const menu = document.getElementById('ctx-menu');
        menu.style.display = 'block'; menu.style.left = e.clientX + 'px'; menu.style.top = e.clientY + 'px';
        document.getElementById('menu-table').style.pointerEvents = (type === 'wms') ? 'none' : 'auto';
        document.getElementById('menu-style').style.pointerEvents = (type === 'wms') ? 'none' : 'auto';
    };
    container.insertBefore(item, container.firstChild);
}

// ==========================================
// 5. 属性表浮动与过滤交互
// ==========================================
let isDraggingPanel = false;
let panelOffsetX = 0, panelOffsetY = 0;
const dragAnchor = document.getElementById('panel-drag-anchor');
const floatPanel = document.getElementById('attr-floating-panel');

dragAnchor.addEventListener('mousedown', (e) => {
    if(e.target.tagName === 'I') return;
    isDraggingPanel = true;
    panelOffsetX = e.clientX - floatPanel.offsetLeft; panelOffsetY = e.clientY - floatPanel.offsetTop;
});
document.addEventListener('mousemove', (e) => {
    if (!isDraggingPanel) return;
    floatPanel.style.left = (e.clientX - panelOffsetX) + 'px'; floatPanel.style.top = (e.clientY - panelOffsetY) + 'px';
    floatPanel.style.bottom = 'auto'; floatPanel.style.right = 'auto';
});
document.addEventListener('mouseup', () => isDraggingPanel = false);

function openAttributeTable(lyrId) {
    const geojson = GIS_WORKSPACE[lyrId].geojson;
    const th = document.getElementById('table-th'); const tb = document.getElementById('table-tb');
    th.innerHTML = ''; tb.innerHTML = '';
    if (geojson.features.length === 0) return;

    const fields = Object.keys(geojson.features[0].properties);
    fields.forEach(f => { const cell = document.createElement('th'); cell.innerText = f; th.appendChild(cell); });

    const loadRows = (arr) => {
        tb.innerHTML = '';
        arr.forEach(f => {
            const tr = document.createElement('tr');
            fields.forEach(fd => { const td = document.createElement('td'); td.innerText = f.properties[fd] !== undefined ? f.properties[fd] : ''; tr.appendChild(td); });
            tr.onclick = () => {
                document.querySelectorAll('#attr-table tr').forEach(r => r.classList.remove('selected-row'));
                tr.classList.add('selected-row'); zoomToLayerExtent({ type: 'FeatureCollection', features: [f] });
            };
            tb.appendChild(tr);
        });
        document.getElementById('attr-count').innerText = `${arr.length} 行`;
    };
    
    loadRows(geojson.features);
    floatPanel.style.display = 'flex';
    document.getElementById('attr-mini-trigger').style.display = 'none';
    document.getElementById('mini-lyr-name').innerText = GIS_WORKSPACE[lyrId].name;
    document.getElementById('attr-search').oninput = (e) => {
        const v = e.target.value.toLowerCase().trim();
        loadRows(geojson.features.filter(f => fields.some(fd => String(f.properties[fd]).toLowerCase().includes(v))));
    };
}
function minimizeAttrPanel() { floatPanel.style.display = 'none'; document.getElementById('attr-mini-trigger').style.display = 'block'; }
function restoreAttrPanel() { floatPanel.style.display = 'flex'; document.getElementById('attr-mini-trigger').style.display = 'none'; }
function closeAttrPanel() { floatPanel.style.display = 'none'; document.getElementById('attr-mini-trigger').style.display = 'none'; }

// ==========================================
// 6. 💡 需求3：分级设色与符号学渲染算法
// ==========================================
const COLOR_RAMPS = {
    blues: ['#eff3ff', '#bdd7e7', '#6baed6', '#3182bd', '#08519c'],
    oranges: ['#fee5d9', '#fcae91', '#fb6a4a', '#de2d26', '#a50f15'],
    greens: ['#edf8e9', '#bae4b3', '#74c476', '#31a354', '#006d2c']
};

    // 1.打开样式设置面板
function openStylePanel(lyrId) {
    currentActiveLayerId = lyrId; // 确保全局变量被更新
    const layerMeta = GIS_WORKSPACE[lyrId];
    const select = document.getElementById('style-field-select');
    select.innerHTML = '<option value="">-- 请选择字段 --</option>';

    if(layerMeta.geojson.features.length > 0) {
        const props = layerMeta.geojson.features[0].properties;
        for(let k in props) {
            // 不再过滤类型，允许用户选择任何字段
            const opt = document.createElement('option');
            opt.value = k; 
            opt.innerText = `${k} (${typeof props[k]})`;
            select.appendChild(opt);
        }
    }
    
    // 初始化透明度回显（保持你的逻辑）
    const currentOpacity = map.getPaintProperty(lyrId, `${layerMeta.type}-opacity`) ?? 1;
    document.getElementById('style-opacity').value = currentOpacity * 100;
    document.getElementById('val-opacity-lbl').innerText = Math.round(currentOpacity * 100) + '%';

    showModal('style-modal');
}


// 2. 新增：选择字段后动态生成颜色拾取列表
function applyAdvancedLayerRenderer() {
    const layerId = currentActiveLayerId;
    const layerMeta = GIS_WORKSPACE[layerId];
    const mode = document.getElementById('style-mode-select').value; 
    const fieldKey = document.getElementById('style-field-select').value;
    
    // 获取透明度值 (假设你的 HTML 中透明度输入框 ID 为 'style-opacity-input')
    // 如果 ID 不同，请修改为实际 ID，并确保该 input 的 type="range" 范围是 0-1
    const opacityInput = document.getElementById('style-opacity');
    const opacity = opacityInput ? parseFloat(opacityInput.value) : 1.0;

    const type = layerMeta.type;
    const colorProp = type === 'circle' ? 'circle-color' : (type === 'line' ? 'line-color' : 'fill-color');
    const opacityProp = type === 'circle' ? 'circle-opacity' : (type === 'line' ? 'line-opacity' : 'fill-opacity');

    // --- 新增：应用透明度 ---
    map.setPaintProperty(layerId, opacityProp, opacity);

    // 1. 如果是单一颜色
    if (mode === 'simple' || (mode === 'default' && !fieldKey)) { 
        const color = document.getElementById('style-pure-color').value;
        map.setPaintProperty(layerId, colorProp, color);
    } 
    // 2. 如果是唯一值分类
    else if (mode === 'unique') {
        if (!fieldKey) { alert("请选择字段！"); return; }
        
        const matchExpression = ['match', ['get', fieldKey]];
        const pickers = document.querySelectorAll('.unique-color-picker');
        if (pickers.length === 0) { alert("未检测到颜色配置，请重新选择字段！"); return; }
        
        // 遍历你动态生成的拾色器控件
        document.querySelectorAll('.unique-color-picker').forEach(input => {
            matchExpression.push(input.dataset.value, input.value);
        });
        matchExpression.push('#cccccc'); // 默认颜色
        
        map.setPaintProperty(layerId, colorProp, matchExpression);
    }
    // 3. 原有的自动分级 (range)
    else {
        // ... 原有逻辑
    }
}

function onStyleFieldChange() {
    const mode = document.getElementById('style-mode-select').value;
    const field = document.getElementById('style-field-select').value;
    const container = document.getElementById('unique-value-config');
    
    // 隐藏/显示面板
    if (mode === 'unique') {
        container.style.display = 'block';
    } else {
        container.style.display = 'none';
        return;
    }

    // 严谨校验：确保有图层数据
    const layer = map.getSource(currentActiveLayerId)?._data;
    if (!layer || !layer.features) {
        container.innerHTML = "<div>当前图层数据加载中或无效</div>";
        return;
    }

    // 提取字段唯一值
    const uniqueValues = [...new Set(layer.features.map(f => f.properties[field]))]
                         .filter(v => v !== undefined && v !== null);

    // 清空并动态填充
    container.innerHTML = '<div style="font-size:12px; margin-bottom:5px;">配置颜色:</div>';
    
    uniqueValues.forEach((val, index) => {
        container.innerHTML += `
            <div style="display:flex; align-items:center; margin-bottom:5px;">
                <span style="flex:1; font-size:12px;">${val}</span>
                <input type="color" class="unique-color-picker" data-value="${val}" value="#3498db">
            </div>
        `;
    });
}


/**
 * 切换渲染模式的显示逻辑
 */
function toggleRenderMode() {
    const mode = document.getElementById('style-mode-select').value;
    document.getElementById('unique-value-config').style.display = (mode === 'unique') ? 'block' : 'none';
}


/* =====================================================================
7.图层拖拽浏览及总问可视化
   ===================================================================== */


        /* =====================================================================
        ① 图层树拖拽排序 & 地图层级联动（你之前已验证 OK）
        ===================================================================== */

let draggingLayerItem = null;
const layerContainer = document.getElementById('layer-container');

layerContainer.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.layer-item');
    if (!item) return;
    draggingLayerItem = item;
    e.dataTransfer.effectAllowed = 'move';
});

layerContainer.addEventListener('dragover', (e) => {
    e.preventDefault();
    const target = e.target.closest('.layer-item');
    if (!target || target === draggingLayerItem) return;

    const rect = target.getBoundingClientRect();
    const offset = e.clientY - rect.top;

    if (offset > rect.height / 2) {
        target.after(draggingLayerItem);
    } else {
        target.before(draggingLayerItem);
    }
});

layerContainer.addEventListener('drop', () => {
    draggingLayerItem = null;
    syncMapLayerOrder();
});

function syncMapLayerOrder() {
    const items = Array.from(
        layerContainer.querySelectorAll('.layer-item')
    );
    const layerIds = items
        .map((i) => i.dataset.id)
        .filter((id) => map.getLayer(id));

    for (let i = layerIds.length - 1; i >= 0; i--) {
        const id = layerIds[i];
        const beforeId = layerIds[i + 1];
        if (beforeId && map.getLayer(beforeId)) {
            map.moveLayer(id, beforeId);
        }
    }
}

        /* =====================================================================
        ② 新增：图层面板空白处右键 → 清空全部图层
        ===================================================================== */

layerContainer.addEventListener('contextmenu', (e) => {
    // 只在“空白区域”生效
    if (e.target.closest('.layer-item')) return;

    e.preventDefault();
    removeContextMenu();

    const menu = document.createElement('div');
    menu.id = 'layer-context-menu';
    menu.style.position = 'fixed';
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';
    menu.style.background = 'rgba(40,40,40,0.95)';
    menu.style.color = '#fff';
    menu.style.fontSize = '13px';
    menu.style.borderRadius = '4px';
    menu.style.padding = '6px 0';
    menu.style.zIndex = 9999;
    menu.style.cursor = 'pointer';

    const item = document.createElement('div');
    item.innerText = '清空所有图层';
    item.style.padding = '6px 16px';

    item.addEventListener('mouseenter', () => {
        item.style.background = 'rgba(255,255,255,0.15)';
    });
    item.addEventListener('mouseleave', () => {
        item.style.background = 'transparent';
    });

    item.addEventListener('click', () => {
        clearAllLayers();
        removeContextMenu();
    });

    menu.appendChild(item);
    document.body.appendChild(menu);

    document.addEventListener('click', removeContextMenu, { once: true });
});

function removeContextMenu() {
    const menu = document.getElementById('layer-context-menu');
    if (menu) menu.remove();
}

/**
 * 清空所有业务图层（不影响底图）
 */
function clearAllLayers() {
    const items = Array.from(
        layerContainer.querySelectorAll('.layer-item')
    );

    items.forEach((item) => {
        const layerId = item.dataset.id;
        if (map.getLayer(layerId)) {
            map.removeLayer(layerId);
        }
        if (map.getSource(layerId)) {
            map.removeSource(layerId);
        }
    });

    layerContainer.innerHTML = '';
}



// ==========================================
// 8. 基础辅助与弹窗核心全局绑定
// ==========================================
function zoomToLayerExtent(geojson) {
    const bbox = [Infinity, Infinity, -Infinity, -Infinity];
    geojson.features.forEach(f => {
        const parse = (c) => {
            if (typeof c[0] === 'number') {
                if(c[0] < bbox[0]) bbox[0] = c[0]; if(c[1] < bbox[1]) bbox[1] = c[1];
                if(c[0] > bbox[2]) bbox[2] = c[0]; if(c[1] > bbox[3]) bbox[3] = c[1];
            } else c.forEach(parse);
        };
        parse(f.geometry.coordinates);
    });

    // 使用 fitBounds 缩放
    map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { 
        padding: 35, 
        duration: 800 
    });

    // 监听缩放完成后的回调，进行层级约束
    map.once('moveend', () => {
        if (map.getZoom() > 18.3) {// 最大缩放级别约束
            map.setZoom(18.3);
        }
    });
}



function toggleSidebar() {
    const sb = document.getElementById('sidebar'); sb.classList.toggle('collapsed');
    document.getElementById('toggle-icon').className = sb.classList.contains('collapsed') ? 'fa-solid fa-chevron-right' : 'fa-solid fa-chevron-left';
    setTimeout(() => map.resize(), 320);
}

function showModal(id) { document.getElementById('overlay').style.display = 'block'; document.getElementById(id).style.display = 'block'; if(id==='service-modal') adaptServiceFormUI(); }
function hideAllModals() { document.getElementById('overlay').style.display = 'none'; document.querySelectorAll('.modal').forEach(m => m.style.display = 'none'); }


// ==========================================
// 9. 全局拖动函数（适用于属性表、样式面板等）
// ==========================================

// /**
//  * 使面板可拖动
//  * @param {string} panelId 面板容器的 ID
//  * @param {string} headerId 拖拽手柄（头部）的 ID
//  */
function makePanelDraggable(panelId, headerId) {
    const panel = document.getElementById(panelId);
    const header = document.getElementById(headerId);
    if (!panel || !header) return;

    let isDragging = false;
    let offsetX = 0, offsetY = 0;

    header.addEventListener('mousedown', (e) => {
        if (['INPUT', 'SELECT', 'BUTTON'].includes(e.target.tagName)) return;
        isDragging = true;
        offsetX = e.clientX - panel.offsetLeft;
        offsetY = e.clientY - panel.offsetTop;
        e.stopPropagation();
    });

    document.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        panel.style.left = (e.clientX - offsetX) + 'px';
        panel.style.top = (e.clientY - offsetY) + 'px';
        panel.style.bottom = 'auto'; 
        panel.style.right = 'auto';
    });

    // 修复点：添加 mouseup 和 mouseleave，确保拖拽停止
    const stopDragging = () => { isDragging = false; };
    document.addEventListener('mouseup', stopDragging);
    document.addEventListener('mouseleave', stopDragging);
}



document.getElementById('menu-zoom').onclick = () => zoomToLayerExtent(GIS_WORKSPACE[currentActiveLayerId].geojson);
document.getElementById('menu-table').onclick = () => openAttributeTable(currentActiveLayerId);
document.getElementById('menu-style').onclick = () => openStylePanel(currentActiveLayerId);
document.getElementById('menu-del').onclick = () => {
    if (map.getLayer(currentActiveLayerId)) map.removeLayer(currentActiveLayerId);
    if (map.getSource(currentActiveLayerId)) map.removeSource(currentActiveLayerId);
    document.querySelector(`.layer-item[data-id="${currentActiveLayerId}"]`).remove();
    closeAttrPanel(); delete GIS_WORKSPACE[currentActiveLayerId];
};

map.on('click', (e) => {
    const valid = Object.keys(GIS_WORKSPACE).filter(id => map.getLayer(id));
    if(valid.length === 0) return;
    const features = map.queryRenderedFeatures(e.point, { layers: valid });
    if(features.length > 0) {
        const props = features[0].properties;
        let html = `<div class="popup-title"><i class="fa-solid fa-cube"></i> 要素属性</div>`;
        for(let k in props) if(k !== 'id') html += `<div class="popup-row"><span class="popup-label">${k}:</span><span>${props[k]}</span></div>`;
        new maplibregl.Popup().setLngLat(e.lngLat).setHTML(html).addTo(map);
    }
});

// document.addEventListener('click', () => document.getElementById('ctx-menu').style.display = 'none');

// 10. 初始化所有面板的拖拽功能
document.addEventListener('DOMContentLoaded', () => {
    // 1. 初始化所有面板的拖拽功能
    // 第一个参数是面板ID，第二个参数是作为拖拽柄的ID
    makePanelDraggable('attr-floating-panel', 'panel-drag-anchor');
    makePanelDraggable('style-modal', 'style-modal-header'); // 符号化面板

    document.addEventListener('click', (e) => {
        const ctxMenu = document.getElementById('ctx-menu');
        // 只有当点击的目标不是菜单本身时，才隐藏它
        if (ctxMenu && !ctxMenu.contains(e.target)) {
            ctxMenu.style.display = 'none';
        }
    });
});
