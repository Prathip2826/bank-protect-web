/* Statement PDFs -> transactions. Works in the app (pdf.js) and in Node (for tests). */
(function (root) {
  const MON = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  const mon = s => MON.indexOf(s.slice(0, 3).toLowerCase());

  /** Text of a PDF, one line per visual row (items with the same y), so each entry reads in order. */
  async function pdfLines(pdfjs, data) {
    const doc = await pdfjs.getDocument({ data, disableFontFace: true, isEvalSupported: false }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rows = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const x = it.transform[4], y = it.transform[5];
        let r = rows.find(r => Math.abs(r.y - y) < 3);
        if (!r) { r = { y, parts: [] }; rows.push(r); }
        r.parts.push({ x, s: it.str });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) out.push(r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(" ").replace(/\s+/g, " ").trim());
      out.push("");
    }
    return out.join("\n");
  }

  /** One name per bank, so statements and the app's bank list line up. */
  function canon(raw) {
    const s = (raw || "").toUpperCase().replace(/[^A-Z]/g, "");
    const m = [["KOTAK","Kotak"],["AIRTEL","Airtel Payments Bank"],["JIO","Jio Payments Bank"],["STATEBANK","SBI"],["SBI","SBI"],
      ["HDFC","HDFC"],["ICICI","ICICI"],["AXIS","Axis"],["INDIANOVERSEAS","IOB"],["INDIANBANK","Indian Bank"],["CANARA","Canara"],
      ["KARURVYSYA","KVB"],["TAMILNADMERC","TMB"],["CITYUNION","City Union"],["BANKOFBARODA","Bank of Baroda"],["BANKOFINDIA","Bank of India"],
      ["PUNJABNATIONAL","PNB"],["UNIONBANK","Union Bank"],["IDFC","IDFC First"],["FEDERAL","Federal"],["YESBANK","Yes Bank"],
      ["PAYTMPAYMENTS","Paytm Payments Bank"],["INDIAPOST","India Post Bank"],["EQUITAS","Equitas"],["AUSMALL","AU Bank"]];
    for (const [k, v] of m) if (s.includes(k)) return v;
    return "";
  }

  function mkTime(y, m, d, hh, mm) { return new Date(y, m, d, hh, mm, 0, 0).getTime(); }

  /** PhonePe "Transaction Statement": Date | Transaction Details | Type | Amount, with "Credited to / Paid by XXXX1234". */
  function parsePhonePe(text, accounts) {
    const DATE = /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})/g;
    const starts = []; let m;
    while ((m = DATE.exec(text))) starts.push(m.index);
    const out = [];
    for (let k = 0; k < starts.length; k++) {
      const c = text.slice(starts[k], k + 1 < starts.length ? starts[k + 1] : text.length);
      const ty = c.match(/\b(CREDIT|DEBIT)\b/), am = c.match(/(?:₹|Rs\.?|INR)\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
      const d = c.match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})/);
      if (!ty || !am || !d) continue;
      let hh = 12, mm = 0, exact = false;
      const tm = c.match(/(\d{1,2}):(\d{2})\s*([ap]m)/i);
      if (tm) { hh = (+tm[1]) % 12 + (tm[3].toLowerCase() === "pm" ? 12 : 0); mm = +tm[2]; exact = true; }
      const who = c.match(/(Received from|Paid to|Payment to|Refund from|Transfer to|Transfer from)\s+(.+?)(?=\s+(?:CREDIT|DEBIT)\b|\s+Transaction ID|\n|\s+(?:₹|Rs))/);
      const ac = c.match(/(?:Credited to|Paid by|Debited from)\s+\S*?\s*[X*x]{2,}(\d{3,6})/);
      const tid = c.match(/Transaction ID\s*:?\s*([A-Z0-9]{10,})/);
      const last4 = ac ? ac[1].slice(-4) : "";
      out.push({
        id: tid ? "pp-" + tid[1] : "pp-" + d[0] + (tm ? tm[0] : "") + am[1] + k,
        time: mkTime(+d[3], mon(d[1]), +d[2], hh, mm), exact,
        type: ty[1] === "CREDIT" ? "in" : "out",
        amount: parseFloat(am[1].replace(/,/g, "")),
        party: who ? who[2].replace(/\s+/g, " ").trim() : "",
        last4, bank: last4 && accounts[last4] ? accounts[last4] : "",
        app: "PhonePe", source: "statement"
      });
    }
    return out;
  }

  /** Paytm and other UPI statements: best effort (dates, ±amounts, Paid to / Received from, bank or account). */
  function parseGeneric(text, accounts, app) {
    const lines = text.split("\n");
    const DATE = /\b(\d{1,2})[ -]?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[ ,'-]*(\d{2,4})?\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}),? (\d{4})\b|\b(\d{2})[\/-](\d{2})[\/-](\d{4})\b/i;
    const out = []; let cur = null;
    const flush = () => { if (cur && cur.amount > 0 && cur.type) out.push(cur); cur = null; };
    let lastDate = null;
    lines.forEach((ln, i) => {
      const dm = ln.match(DATE);
      if (dm) {
        let y, mo, d;
        if (dm[2]) { d = +dm[1]; mo = mon(dm[2]); y = dm[3] ? (dm[3].length === 2 ? 2000 + +dm[3] : +dm[3]) : new Date().getFullYear(); }
        else if (dm[4]) { mo = mon(dm[4]); d = +dm[5]; y = +dm[6]; }
        else { d = +dm[7]; mo = +dm[8] - 1; y = +dm[9]; }
        lastDate = [y, mo, d];
      }
      const am = ln.match(/([+-])?\s*(?:₹|Rs\.?|INR)\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
      if (am && lastDate) {
        flush();
        const low = ln.toLowerCase();
        let type = am[1] === "+" ? "in" : am[1] === "-" ? "out" : null;
        if (!type) type = /received|credited|refund|added|cashback/.test(low) ? "in" : /paid|sent|debited|transfer to|payment to/.test(low) ? "out" : null;
        cur = { id: "", time: mkTime(lastDate[0], lastDate[1], lastDate[2], 12, 0), exact: false, type,
          amount: parseFloat(am[2].replace(/,/g, "")), party: "", last4: "", bank: "", app, source: "statement", _ctx: ln };
      }
      if (!cur) return;
      cur._ctx += " " + ln;
      const low = ln.toLowerCase();
      if (!cur.type) cur.type = /received|credited|refund/.test(low) ? "in" : /paid|sent|debited/.test(low) ? "out" : null;
      const who = ln.match(/(?:Paid to|Sent to|Money sent to|Received from|Money received from|Payment to|Transfer to)\s*:?\s*(.+?)(?:\s+(?:UPI|Ref|Txn|Order|₹|Rs|[+-]\s*Rs)|$)/i);
      if (who && !cur.party) cur.party = who[1].trim();
      const tm = ln.match(/(\d{1,2}):(\d{2})\s*([ap]m)/i);
      if (tm && !cur.exact) { const dt = new Date(cur.time); cur.time = mkTime(dt.getFullYear(), dt.getMonth(), dt.getDate(), (+tm[1]) % 12 + (tm[3].toLowerCase() === "pm" ? 12 : 0), +tm[2]); cur.exact = true; }
      const ac = ln.match(/[X*x]{2,}\s?(\d{3,6})|(?:A\/c|Account|-)\s*(\d{2,4})\b/);
      if (ac && !cur.last4) cur.last4 = (ac[1] || ac[2]).slice(-4);
      const b = canon(ln);
      if (b && !cur.bank) cur.bank = b;
      const ref = ln.match(/(?:UPI Ref(?:\.|erence)? No\.?|Ref(?:erence)? No\.?|Order ID|Txn ID|Transaction ID)\s*:?\s*([A-Za-z0-9]{6,})/i);
      if (ref && !cur.id) cur.id = app.toLowerCase() + "-" + ref[1];
    });
    flush();
    return out.map((t, i) => {
      if (!t.bank && t.last4 && accounts[t.last4]) t.bank = accounts[t.last4];
      if (!t.id) t.id = app.toLowerCase() + "-" + t.time + "-" + t.amount + "-" + i;
      delete t._ctx;
      return t;
    });
  }

  function detect(text) {
    if (/Transaction Statement for|PhonePe/i.test(text) && /\b(CREDIT|DEBIT)\b/.test(text)) return "PhonePe";
    if (/paytm/i.test(text)) return "Paytm";
    if (/google pay|gpay/i.test(text)) return "GPay";
    return "Other";
  }

  function parse(text, accounts) {
    const app = detect(text);
    const list = app === "PhonePe" ? parsePhonePe(text, accounts) : parseGeneric(text, accounts, app);
    return { app, list };
  }

  const api = { pdfLines, parse, parsePhonePe, parseGeneric, canon, detect };
  if (typeof module !== "undefined") module.exports = api; else root.Statement = api;
})(this);
