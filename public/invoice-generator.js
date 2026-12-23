(function () {
  "use strict";

  function initNappixInvoice(fields, message, isEnglish) {
    if (!fields || !message) return;
    fields.innerHTML = "";
    const root = document.createElement("section");
    root.className = "percentage-calculator nappix-invoice";
    const en = Boolean(isEnglish);
    const t = (es, english) => en ? english : es;
    root.innerHTML = \`
      <style>
        .nappix-invoice{color:#25213a}
        .nappix-invoice .iv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
        .nappix-invoice .iv-field{min-width:0}
        .nappix-invoice label{display:block;font-size:13px;font-weight:700;margin:0 0 6px}
        .nappix-invoice input,.nappix-invoice select,.nappix-invoice textarea{width:100%;max-width:100%;padding:11px;border:1px solid #e5e0ef;border-radius:9px;font:inherit;background:#fff;color:#25213a}
        .nappix-invoice textarea{min-height:76px;resize:vertical}
        .nappix-invoice .iv-section{margin:22px 0 10px;font-size:16px}
        .nappix-invoice .iv-items{display:grid;gap:9px}
        .nappix-invoice .iv-item{display:grid;grid-template-columns:minmax(0,2fr) .65fr 1fr 1fr 38px;gap:8px;align-items:end;padding:11px;background:#faf9fd;border:1px solid #eeeaf5;border-radius:11px}
        .nappix-invoice .iv-item label{font-size:11px}
        .nappix-invoice .iv-item input{padding:9px}
        .nappix-invoice .iv-actions{display:flex;gap:9px;flex-wrap:wrap;margin-top:13px}
        .nappix-invoice .iv-btn{border:0;border-radius:9px;padding:11px 15px;font:inherit;font-weight:700;cursor:pointer;background:#7046e8;color:#fff}
        .nappix-invoice .iv-btn.secondary{background:#eee9fb;color:#4321a5}
        .nappix-invoice .iv-btn.danger{background:#fff0f0;color:#a32323;padding:9px}
        .nappix-invoice .iv-summary{margin:16px 0 0 auto;max-width:310px;background:#faf9fd;border-radius:12px;padding:14px}
        .nappix-invoice .iv-summary div{display:flex;justify-content:space-between;gap:15px;margin:7px 0;font-size:14px}
        .nappix-invoice .iv-summary .iv-grand{border-top:1px solid #ded8ed;padding-top:11px;font-size:19px;font-weight:800}
        .nappix-invoice .iv-logo-preview{display:none;max-width:150px;max-height:80px;object-fit:contain;margin-top:9px}
        .nappix-invoice .iv-hint{font-size:12px;color:#77738a;margin:6px 0}
        .nappix-invoice .iv-preview{margin-top:20px;border:1px solid #e8e3f0;border-radius:12px;padding:14px;background:#fff;overflow:auto}
        .nappix-invoice .iv-preview:empty{display:none}
        .nappix-invoice .iv-preview-paper{min-width:520px;max-width:760px;margin:auto;padding:28px;color:#25213a;background:#fff;font:13px Arial,sans-serif}
        .nappix-invoice .iv-preview-paper h2{margin:0;color:#4321a5;font-size:26px}
        .nappix-invoice .iv-preview-paper .iv-head{display:flex;justify-content:space-between;gap:20px;border-bottom:3px solid #7046e8;padding-bottom:18px}
        .nappix-invoice .iv-preview-paper .iv-head img{max-width:120px;max-height:65px;object-fit:contain}
        .nappix-invoice .iv-preview-paper .iv-parties{display:grid;grid-template-columns:1fr 1fr;gap:25px;margin:22px 0}
        .nappix-invoice .iv-preview-paper .iv-parties p{margin:5px 0;white-space:pre-line}
        .nappix-invoice .iv-preview-paper table{width:100%;border-collapse:collapse;margin:20px 0}
        .nappix-invoice .iv-preview-paper th{background:#f0edfc;color:#4321a5}
        .nappix-invoice .iv-preview-paper th,.nappix-invoice .iv-preview-paper td{padding:10px;text-align:left;border-bottom:1px solid #e8e3f0}
        .nappix-invoice .iv-preview-paper .iv-totals{width:260px;margin-left:auto}
        .nappix-invoice .iv-preview-paper .iv-totals div{display:flex;justify-content:space-between;padding:5px 0}
        .nappix-invoice .iv-preview-paper .iv-totals .grand{font-size:18px;font-weight:bold;border-top:2px solid #7046e8;padding-top:10px}
        .nappix-invoice .iv-preview-paper .iv-notes{margin-top:24px;padding:12px;background:#faf9fd;white-space:pre-line}
        .nappix-invoice .iv-disclaimer{font-size:11px;color:#77738a;margin-top:20px}
        .nappix-invoice .iv-template-modern{--iv-accent:#7046e8}
        .nappix-invoice .iv-template-corporate{--iv-accent:#263b59}
        .nappix-invoice .iv-template-creative{--iv-accent:#078b83}
        .nappix-invoice .iv-template-elegant{--iv-accent:#9a7444}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] h2{color:var(--iv-accent)}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] .iv-head{border-color:var(--iv-accent)}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] th{color:var(--iv-accent);background:color-mix(in srgb,var(--iv-accent) 10%,white)}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] .iv-totals .grand{border-color:var(--iv-accent)}
        @media(max-width:620px){.nappix-invoice .iv-grid{grid-template-columns:1fr}.nappix-invoice .iv-item{grid-template-columns:1fr 1fr}.nappix-invoice .iv-item .iv-desc{grid-column:1/-1}.nappix-invoice .iv-item .iv-remove{grid-column:2}.nappix-invoice .iv-preview-paper{min-width:480px}}
        @media print{body{background:#fff}.nappix-invoice .iv-preview{border:0;padding:0}.nappix-invoice .iv-preview-paper{min-width:0;padding:0}}
      </style>
      <div class="iv-grid">
        <div class="iv-field"><label for="iv-template">\${t("Diseño de factura","Invoice design")}</label><select id="iv-template"><option value="modern">\${t("Moderno","Modern")}</option><option value="corporate">\${t("Corporativo","Corporate")}</option><option value="creative">\${t("Creativo","Creative")}</option><option value="elegant">\${t("Elegante","Elegant")}</option></select></div>
        <div class="iv-field"><label for="iv-currency">\${t("Moneda","Currency")}</label><select id="iv-currency"><option value="COP">COP · Peso colombiano</option><option value="USD">USD · US dollar</option><option value="EUR">EUR · Euro</option></select></div>
        <div class="iv-field"><label for="iv-logo">\${t("Logo (PNG o JPG)","Logo (PNG or JPG)")}</label><input id="iv-logo" type="file" accept="image/png,image/jpeg"><img class="iv-logo-preview" id="iv-logo-preview" alt="Logo preview"><p class="iv-hint">\${t("La imagen se procesa localmente en tu navegador.","The image is processed locally in your browser.")}</p></div>
        <div class="iv-field"><label for="iv-number">\${t("Número de factura","Invoice number")}</label><input id="iv-number" value="001" maxlength="40"></div>
        <div class="iv-field"><label for="iv-date">\${t("Fecha de emisión","Issue date")}</label><input id="iv-date" type="date"></div>
        <div class="iv-field"><label for="iv-due">\${t("Fecha de vencimiento","Due date")}</label><input id="iv-due" type="date"></div>
      </div>
      <h3 class="iv-section">\${t("Datos del emisor / negocio","Seller / business details")}</h3>
      <div class="iv-grid">
        <div class="iv-field"><label for="iv-seller">\${t("Nombre o razón social *","Name or business name *")}</label><input id="iv-seller" maxlength="120"></div>
        <div class="iv-field"><label for="iv-nit">\${t("NIT / identificación","Tax ID")}</label><input id="iv-nit" maxlength="60"></div>
        <div class="iv-field"><label for="iv-seller-address">\${t("Dirección","Address")}</label><input id="iv-seller-address" maxlength="180"></div>
        <div class="iv-field"><label for="iv-seller-phone">\${t("Teléfono","Phone")}</label><input id="iv-seller-phone" maxlength="50"></div>
        <div class="iv-field"><label for="iv-seller-email">Email</label><input id="iv-seller-email" type="email" maxlength="120"></div>
      </div>
      <h3 class="iv-section">\${t("Datos del cliente","Customer details")}</h3>
      <div class="iv-grid">
        <div class="iv-field"><label for="iv-customer">\${t("Nombre o razón social *","Name or business name *")}</label><input id="iv-customer" maxlength="120"></div>
        <div class="iv-field"><label for="iv-customer-id">\${t("Documento / NIT","ID / Tax ID")}</label><input id="iv-customer-id" maxlength="60"></div>
        <div class="iv-field"><label for="iv-customer-address">\${t("Dirección","Address")}</label><input id="iv-customer-address" maxlength="180"></div>
        <div class="iv-field"><label for="iv-customer-phone">\${t("Teléfono","Phone")}</label><input id="iv-customer-phone" maxlength="50"></div>
        <div class="iv-field"><label for="iv-customer-email">Email</label><input id="iv-customer-email" type="email" maxlength="120"></div>
      </div>
      <h3 class="iv-section">\${t("Productos o servicios","Products or services")}</h3>
      <div class="iv-items" id="iv-items"></div>
      <div class="iv-actions"><button class="iv-btn secondary" type="button" id="iv-add">\${t("+ Añadir concepto","+ Add item")}</button></div>
      <div class="iv-grid" style="margin-top:18px">
        <div class="iv-field"><label for="iv-discount">\${t("Descuento (%)","Discount (%)")}</label><input id="iv-discount" type="number" min="0" max="100" step="0.01" value="0"></div>
        <div class="iv-field"><label for="iv-tax">\${t("Impuesto / IVA (%)","Tax / VAT (%)")}</label><input id="iv-tax" type="number" min="0" max="100" step="0.01" value="0"></div>
        <div class="iv-field"><label for="iv-payment">\${t("Método de pago","Payment method")}</label><select id="iv-payment"><option value="">\${t("Seleccionar","Select")}</option><option>\${t("Efectivo","Cash")}</option><option>Transferencia</option><option>Tarjeta</option><option>Nequi</option><option>Daviplata</option><option>PayPal</option><option>\${t("Otro","Other")}</option></select></div>
        <div class="iv-field"><label for="iv-terms">\${t("Condiciones de pago","Payment terms")}</label><input id="iv-terms" maxlength="160" placeholder="\${t("Ej. Pago a 15 días","e.g. Due in 15 days")}"></div>
      </div>
      <div class="iv-summary" aria-live="polite"><div><span>\${t("Subtotal","Subtotal")}</span><strong id="iv-subtotal">—</strong></div><div><span>\${t("Descuento","Discount")}</span><strong id="iv-discount-value">—</strong></div><div><span>\${t("Impuesto","Tax")}</span><strong id="iv-tax-value">—</strong></div><div class="iv-grand"><span>Total</span><strong id="iv-total">—</strong></div></div>
      <h3 class="iv-section">\${t("Notas adicionales","Additional notes")}</h3>
      <textarea id="iv-notes" maxlength="1200" placeholder="\${t("Gracias por tu compra.","Thank you for your business.")}"></textarea>
      <div class="iv-actions">
        <button class="iv-btn secondary" type="button" id="iv-preview">\${t("Actualizar vista previa","Update preview")}</button>
        <button class="iv-btn" type="button" id="iv-pdf">\${t("Descargar / imprimir PDF","Download / print PDF")}</button>
        <button class="iv-btn danger" type="button" id="iv-reset">\${t("Limpiar formulario","Clear form")}</button>
      </div>
      <div class="iv-preview" id="iv-preview-area" aria-live="polite"></div>
      <p class="iv-disclaimer">\${t("Documento comercial básico. No es una factura electrónica validada ni certificada por la DIAN.","Basic commercial document. It is not a DIAN-validated or certified electronic invoice.")}</p>
    \`;
    fields.appendChild(root);

    const $ = selector => root.querySelector(selector);
    const itemsBox = $("#iv-items");
    let logoData = "";
    const today = new Date();
    const localDate = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    $("#iv-date").value = localDate;

    const esc = value => String(value == null ? "" : value).replace(/[&<>"']/g, char => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    })[char]);
    const number = selector => {
      const value = Number($(selector).value);
      return Number.isFinite(value) ? Math.max(0, value) : 0;
    };
    const money = value => new Intl.NumberFormat(en ? "en-US" : "es-CO", {
      style:"currency", currency:$("#iv-currency").value, maximumFractionDigits:2
    }).format(Number.isFinite(value) ? value : 0);

    function addItem(description = "", quantity = 1, price = 0) {
      const row = document.createElement("div");
      row.className = "iv-item";
      row.innerHTML = \`
        <div class="iv-field iv-desc"><label>\${t("Descripción","Description")}</label><input class="iv-description" maxlength="160" placeholder="\${t("Producto o servicio","Product or service")}"></div>
        <div class="iv-field"><label>\${t("Cantidad","Qty")}</label><input class="iv-quantity" type="number" min="0.01" step="any" value="1"></div>
        <div class="iv-field"><label>\${t("Precio unitario","Unit price")}</label><input class="iv-price" type="number" min="0" step="any" value="0"></div>
        <div class="iv-field"><label>\${t("Importe","Amount")}</label><input class="iv-line-total" readonly value="0"></div>
        <button type="button" class="iv-btn danger iv-remove" aria-label="\${t("Quitar concepto","Remove item")}">×</button>\`;
      row.querySelector(".iv-description").value = description;
      row.querySelector(".iv-quantity").value = quantity;
      row.querySelector(".iv-price").value = price;
      row.querySelectorAll("input").forEach(input => input.addEventListener("input", calculate));
      row.querySelector(".iv-remove").addEventListener("click", () => {
        row.remove();
        if (!itemsBox.children.length) addItem();
        calculate();
      });
      itemsBox.appendChild(row);
      calculate();
    }

    function getItems() {
      return Array.from(itemsBox.children).map(row => ({
        description:row.querySelector(".iv-description").value.trim(),
        quantity:Number(row.querySelector(".iv-quantity").value),
        price:Number(row.querySelector(".iv-price").value)
      })).filter(item => item.description && Number.isFinite(item.quantity) && item.quantity > 0 && Number.isFinite(item.price) && item.price >= 0);
    }

    function calculate() {
      let subtotal = 0;
      Array.from(itemsBox.children).forEach(row => {
        const q = Math.max(0, Number(row.querySelector(".iv-quantity").value) || 0);
        const price = Math.max(0, Number(row.querySelector(".iv-price").value) || 0);
        const amount = q * price;
        subtotal += amount;
        row.querySelector(".iv-line-total").value = money(amount);
      });
      const discountRate = Math.min(100, number("#iv-discount"));
      const taxRate = Math.min(100, number("#iv-tax"));
      const discount = subtotal * discountRate / 100;
      const taxable = Math.max(0, subtotal - discount);
      const tax = taxable * taxRate / 100;
      $("#iv-subtotal").textContent = money(subtotal);
      $("#iv-discount-value").textContent = "− " + money(discount);
      $("#iv-tax-value").textContent = money(tax);
      $("#iv-total").textContent = money(taxable + tax);
      return {subtotal, discount, tax, total:taxable + tax, discountRate, taxRate};
    }

    function collect() {
      const seller = $("#iv-seller").value.trim();
      const customer = $("#iv-customer").value.trim();
      const items = getItems();
      if (!seller || !customer) throw new Error(t("Completa el nombre del emisor y del cliente.","Enter the seller and customer names."));
      if (!items.length) throw new Error(t("Añade al menos un concepto válido con cantidad y precio.","Add at least one valid item with quantity and price."));
      const totals = calculate();
      return {
        template:$("#iv-template").value, currency:$("#iv-currency").value, logo:logoData,
        number:$("#iv-number").value.trim() || "001", date:$("#iv-date").value, due:$("#iv-due").value,
        seller, sellerId:$("#iv-nit").value.trim(), sellerAddress:$("#iv-seller-address").value.trim(),
        sellerPhone:$("#iv-seller-phone").value.trim(), sellerEmail:$("#iv-seller-email").value.trim(),
        customer, customerId:$("#iv-customer-id").value.trim(), customerAddress:$("#iv-customer-address").value.trim(),
        customerPhone:$("#iv-customer-phone").value.trim(), customerEmail:$("#iv-customer-email").value.trim(),
        items, payment:$("#iv-payment").value, terms:$("#iv-terms").value.trim(), notes:$("#iv-notes").value.trim(), ...totals
      };
    }

    function buildDocument(data) {
      const sellerExtra = [data.sellerId, data.sellerAddress, data.sellerPhone, data.sellerEmail].filter(Boolean).map(esc).join("<br>");
      const customerExtra = [data.customerId, data.customerAddress, data.customerPhone, data.customerEmail].filter(Boolean).map(esc).join("<br>");
      const rows = data.items.map(item => \`<tr><td>\${esc(item.description)}</td><td>\${item.quantity}</td><td>\${money(item.price)}</td><td>\${money(item.quantity * item.price)}</td></tr>\`).join("");
      const template = "iv-template-" + data.template;
      return \`
        <article class="iv-preview-paper \${template}">
          <div class="iv-head"><div><h2>\${t("FACTURA","INVOICE")}</h2><p><b>#\${esc(data.number)}</b></p></div>\${data.logo ? \`<img src="\${data.logo}" alt="Logo">\` : ""}</div>
          <div class="iv-parties">
            <div><b>\${t("EMISOR","FROM")}</b><p><strong>\${esc(data.seller)}</strong></p><p>\${sellerExtra}</p></div>
            <div><b>\${t("CLIENTE","BILL TO")}</b><p><strong>\${esc(data.customer)}</strong></p><p>\${customerExtra}</p></div>
          </div>
          <p><b>\${t("Fecha de emisión","Issue date")}:</b> \${esc(data.date || "—")} &nbsp; <b>\${t("Vencimiento","Due date")}:</b> \${esc(data.due || "—")}</p>
          <table><thead><tr><th>\${t("Descripción","Description")}</th><th>\${t("Cant.","Qty")}</th><th>\${t("Precio unitario","Unit price")}</th><th>\${t("Importe","Amount")}</th></tr></thead><tbody>\${rows}</tbody></table>
          <div class="iv-totals"><div><span>\${t("Subtotal","Subtotal")}</span><b>\${money(data.subtotal)}</b></div><div><span>\${t("Descuento","Discount")} (\${data.discountRate}%)</span><b>− \${money(data.discount)}</b></div><div><span>\${t("Impuesto","Tax")} (\${data.taxRate}%)</span><b>\${money(data.tax)}</b></div><div class="grand"><span>Total</span><b>\${money(data.total)}</b></div></div>
          \${data.payment || data.terms ? \`<p><b>\${t("Pago","Payment")}:</b> \${esc(data.payment)} \${data.terms ? " · " + esc(data.terms) : ""}</p>\` : ""}
          \${data.notes ? \`<div class="iv-notes"><b>\${t("Notas","Notes")}:</b><br>\${esc(data.notes)}</div>\` : ""}
          <p class="iv-disclaimer">\${t("Documento comercial básico. No es una factura electrónica validada ni certificada por la DIAN.","Basic commercial document. Not a DIAN-validated or certified electronic invoice.")}</p>
        </article>\`;
    }

    function preview() {
      try {
        const data = collect();
        $("#iv-preview-area").innerHTML = buildDocument(data);
        message.className = "message success";
        message.textContent = t("Vista previa actualizada.","Preview updated.");
        return data;
      } catch (error) {
        message.className = "message error";
        message.textContent = error.message;
        return null;
      }
    }

    $("#iv-add").addEventListener("click", () => addItem());
    ["#iv-discount","#iv-tax","#iv-currency"].forEach(selector => $(selector).addEventListener("input", calculate));
    $("#iv-logo").addEventListener("change", event => {
      const file = event.target.files && event.target.files[0];
      if (!file) { logoData = ""; $("#iv-logo-preview").style.display = "none"; return; }
      if (!["image/png","image/jpeg"].includes(file.type) || file.size > 2 * 1024 * 1024) {
        event.target.value = "";
        logoData = "";
        $("#iv-logo-preview").style.display = "none";
        message.className = "message error";
        message.textContent = t("Usa un logo PNG o JPG de máximo 2 MB.","Use a PNG or JPG logo up to 2 MB.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        logoData = String(reader.result || "");
        $("#iv-logo-preview").src = logoData;
        $("#iv-logo-preview").style.display = "block";
        preview();
      };
      reader.onerror = () => {
        message.className = "message error";
        message.textContent = t("No se pudo leer el logo.","Could not read the logo.");
      };
      reader.readAsDataURL(file);
    });
    $("#iv-preview").addEventListener("click", preview);
    $("#iv-pdf").addEventListener("click", () => {
      const data = preview();
      if (!data) return;
      const popup = window.open("", "_blank");
      if (!popup) {
        message.className = "message error";
        message.textContent = t("Permite las ventanas emergentes para imprimir o guardar el PDF.","Allow pop-ups to print or save the PDF.");
        return;
      }
      popup.document.open();
      popup.document.write(\`<!doctype html><html lang="\${en ? "en" : "es"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>\${t("Factura","Invoice")} \${esc(data.number)}</title><style>
        *{box-sizing:border-box}body{margin:0;padding:35px;color:#25213a;font:13px Arial,sans-serif}
        .iv-preview-paper{max-width:800px;margin:auto}.iv-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #7046e8;padding-bottom:18px}
        .iv-head h2{margin:0;color:#4321a5;font-size:26px}.iv-head img{max-width:120px;max-height:65px;object-fit:contain}
        .iv-parties{display:grid;grid-template-columns:1fr 1fr;gap:25px;margin:22px 0}.iv-parties p{margin:5px 0;white-space:pre-line}
        table{width:100%;border-collapse:collapse;margin:20px 0}th{background:#f0edfc;color:#4321a5}th,td{padding:10px;text-align:left;border-bottom:1px solid #e8e3f0}
        .iv-totals{width:260px;margin-left:auto}.iv-totals div{display:flex;justify-content:space-between;padding:5px 0}.iv-totals .grand{font-size:18px;font-weight:bold;border-top:2px solid #7046e8;padding-top:10px}
        .iv-notes{margin-top:24px;padding:12px;background:#faf9fd;white-space:pre-line}.iv-disclaimer{font-size:11px;color:#777;margin-top:20px}
        .iv-template-corporate h2{color:#263b59}.iv-template-corporate .iv-head{border-color:#263b59}.iv-template-creative h2{color:#078b83}.iv-template-creative .iv-head{border-color:#078b83}.iv-template-elegant h2{color:#9a7444}.iv-template-elegant .iv-head{border-color:#9a7444}
        @page{size:A4;margin:16mm}@media print{body{padding:0}}
      </style></head><body>\${buildDocument(data)}</body></html>\`);
      popup.document.close();
      popup.focus();
      setTimeout(() => popup.print(), 450);
      message.className = "message success";
      message.textContent = t("Factura preparada. Selecciona «Guardar como PDF» en el diálogo de impresión.","Invoice ready. Choose “Save as PDF” in the print dialog.");
    });
    $("#iv-reset").addEventListener("click", () => {
      root.querySelectorAll("input,textarea").forEach(input => {
        if (input.type === "file") input.value = "";
        else if (input.id === "iv-number") input.value = "001";
        else if (input.id === "iv-date") input.value = localDate;
        else if (input.type === "number") input.value = "0";
        else input.value = "";
      });
      $("#iv-template").value = "modern";
      $("#iv-currency").value = "COP";
      $("#iv-payment").value = "";
      logoData = "";
      $("#iv-logo-preview").removeAttribute("src");
      $("#iv-logo-preview").style.display = "none";
      itemsBox.innerHTML = "";
      addItem();
      $("#iv-preview-area").innerHTML = "";
      calculate();
      message.className = "message";
      message.textContent = "";
    });

    addItem();
    window.initNappixInvoice = initNappixInvoice;
  }

  window.initNappixInvoice = initNappixInvoice;
})();