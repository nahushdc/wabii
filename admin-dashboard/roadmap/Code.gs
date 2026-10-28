/**
 * Wabii roadmap: Google Apps Script for the "Roadmap" tab of the control panel.
 *
 * Paste this whole file into the Google Sheet's Apps Script editor
 * (Extensions → Apps Script), run setup() once, then deploy as a web app.
 * Full steps: admin-dashboard/README.md → "Roadmap (Google Sheet)".
 *
 * The sheet holds two tabs:
 *   Features: one row per feature request (you can edit these by hand too)
 *   People:   one row per person who asked for a feature
 *
 * Each request has a status (its lane), a tag (Product, Marketing or
 * Company Ops) and a priority (P0, P1 or P2).
 *
 * Every request must carry the private key that setup() creates, so nobody
 * else can read or change the sheet even if they find the web address.
 * Nothing here sends email.
 */

var STATUSES = ['Feature requests', 'Under review', 'Planned', 'In progress', 'Launched'];
var TAGS = ['Product', 'Marketing', 'Company Ops'];
var PRIORITIES = ['P0', 'P1', 'P2'];
// New columns go at the end so sheets set up earlier keep their columns in place.
var FEATURE_HEADERS = ['id', 'title', 'status', 'description', 'created_at', 'updated_at', 'tag', 'priority'];
var TAG_COL = 7;
var PRIORITY_COL = 8;
var PEOPLE_HEADERS = ['id', 'feature_id', 'name', 'email', 'added_at'];
var MAX = { title: 120, description: 5000, name: 120, email: 200 };

// ---------------------------------------------------------------------------
// One-time setup: creates both tabs with headers, the status, tag and
// priority dropdowns, and the private key. Safe to run again: it keeps
// existing data and the key, and adds any header that's missing (e.g. `tag`
// or `priority` on older sheets).

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var features = ensureSheet_(ss, 'Features', FEATURE_HEADERS);
  ensureSheet_(ss, 'People', PEOPLE_HEADERS);

  var rows = features.getMaxRows() - 1;
  features.getRange(2, 3, rows, 1).setDataValidation(listRule_(STATUSES));
  features.getRange(2, TAG_COL, rows, 1).setDataValidation(listRule_(TAGS));
  features.getRange(2, PRIORITY_COL, rows, 1).setDataValidation(listRule_(PRIORITIES));

  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('ROADMAP_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('ROADMAP_KEY', key);
  }
  Logger.log('Setup done. Your private key (paste it into the Roadmap tab): ' + key);
  return key;
}

function listRule_(values) {
  return SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build();
}

function ensureSheet_(ss, name, headers) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  var first = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  // Fill in only the header cells that are blank, so a re-run never
  // overwrites anything and older sheets just gain the new columns.
  var changed = false;
  var next = first.map(function (v, i) {
    if (String(v).trim() === '') { changed = true; return headers[i]; }
    return v;
  });
  if (changed) {
    sheet.getRange(1, 1, 1, headers.length).setValues([next]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ---------------------------------------------------------------------------
// Web app entry point. The dashboard POSTs a JSON body as text/plain (which
// avoids a browser preflight request that Apps Script can't answer).

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return reply_({ ok: false, error: 'The request was not valid JSON.' });
  }

  var key = PropertiesService.getScriptProperties().getProperty('ROADMAP_KEY');
  if (!key) return reply_({ ok: false, code: 'not_set_up', error: 'Run setup() in the Apps Script editor first.' });
  if (body.key !== key) return reply_({ ok: false, code: 'bad_key', error: 'The private key is wrong.' });

  try {
    if (body.action === 'list') return reply_({ ok: true, data: list_() });

    // Writes wait their turn, so two quick changes can't overwrite each other.
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var data = write_(body);
      return reply_({ ok: true, data: data });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return reply_({ ok: false, error: err && err.userMessage ? err.userMessage : 'Something went wrong in the sheet: ' + err });
  }
}

// Opening the web address in a browser shows this instead of an error page.
function doGet() {
  return ContentService.createTextOutput('Wabii roadmap script is running. Connect it from the control panel.');
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function userError_(message) {
  var err = new Error(message);
  err.userMessage = message;
  return err;
}

// ---------------------------------------------------------------------------
// Reading

function sheets_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var features = ss.getSheetByName('Features');
  var people = ss.getSheetByName('People');
  if (!features || !people) throw userError_('The Features or People tab is missing. Run setup() again.');
  return { features: features, people: people };
}

function rows_(sheet, headers) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, headers.length).getValues();
  return values.map(function (v, i) {
    var row = { _row: i + 2 };
    headers.forEach(function (h, j) { row[h] = v[j]; });
    return row;
  });
}

function normPriority_(v) {
  var p = String(v == null ? '' : v).trim().toUpperCase();
  return PRIORITIES.indexOf(p) >= 0 ? p : '';
}

function iso_(v) {
  if (v instanceof Date) return v.toISOString();
  return v ? String(v) : null;
}

function list_() {
  var s = sheets_();
  var features = rows_(s.features, FEATURE_HEADERS);
  var people = rows_(s.people, PEOPLE_HEADERS);

  // Rows typed straight into the sheet may have no id yet; give them one so
  // the dashboard can refer to them.
  features.forEach(function (f) {
    if (!f.id && String(f.title).trim()) {
      f.id = newId_();
      s.features.getRange(f._row, 1).setValue(f.id);
      if (!f.created_at) {
        f.created_at = new Date();
        s.features.getRange(f._row, 5).setValue(f.created_at);
      }
    }
  });

  var byFeature = {};
  people.forEach(function (p) {
    if (!p.feature_id || (!String(p.name).trim() && !String(p.email).trim())) return;
    (byFeature[p.feature_id] = byFeature[p.feature_id] || []).push({
      id: String(p.id || ''),
      name: String(p.name || ''),
      email: String(p.email || ''),
      added_at: iso_(p.added_at),
    });
  });

  return {
    statuses: STATUSES,
    tags: TAGS, // tells the dashboard this version of the script saves tags
    priorities: PRIORITIES, // ...and priorities
    features: features
      .filter(function (f) { return f.id && String(f.title).trim(); })
      .map(function (f) {
        var status = String(f.status || '').trim();
        return {
          id: String(f.id),
          title: String(f.title),
          // A hand-typed status that isn't one of the five lands in the first lane.
          status: STATUSES.indexOf(status) >= 0 ? status : STATUSES[0],
          raw_status: status,
          // Blank (or anything that isn't one of the tags) shows as untagged.
          tag: TAGS.indexOf(String(f.tag || '').trim()) >= 0 ? String(f.tag).trim() : '',
          // Hand-typed "p0" counts as P0; anything else shows as no priority.
          priority: normPriority_(f.priority),
          description: String(f.description || ''),
          created_at: iso_(f.created_at),
          updated_at: iso_(f.updated_at),
          people: byFeature[f.id] || [],
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// Writing

function newId_() {
  return Utilities.getUuid().slice(0, 8);
}

// Text starting with = + - @ would turn into a formula in the sheet. A leading
// apostrophe keeps it as plain text (and Sheets hides the apostrophe).
function safe_(value, max, label) {
  var text = String(value == null ? '' : value).trim();
  if (text.length > max) throw userError_(label + ' is too long (max ' + max + ' characters).');
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function findRow_(sheet, id) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2;
  }
  return 0;
}

function write_(body) {
  var s = sheets_();
  var now = new Date();

  switch (body.action) {
    case 'create_feature': {
      var title = safe_(body.title, MAX.title, 'Title');
      if (!title) throw userError_('Give the feature a title.');
      var status = STATUSES.indexOf(body.status) >= 0 ? body.status : STATUSES[0];
      var tag = TAGS.indexOf(body.tag) >= 0 ? body.tag : '';
      var priority = PRIORITIES.indexOf(body.priority) >= 0 ? body.priority : '';
      var id = newId_();
      s.features.appendRow([id, title, status, safe_(body.description, MAX.description, 'Description'), now, now, tag, priority]);
      return { id: id };
    }

    case 'update_feature': {
      var row = findRow_(s.features, body.id);
      if (!row) throw userError_('That feature is no longer in the sheet. Refresh the page.');
      var current = s.features.getRange(row, 1, 1, FEATURE_HEADERS.length).getValues()[0];
      var next = current.slice();
      if (body.title !== undefined) {
        next[1] = safe_(body.title, MAX.title, 'Title');
        if (!next[1]) throw userError_('The title can’t be empty.');
      }
      if (body.status !== undefined) {
        if (STATUSES.indexOf(body.status) < 0) throw userError_('Unknown status.');
        next[2] = body.status;
      }
      if (body.description !== undefined) next[3] = safe_(body.description, MAX.description, 'Description');
      if (body.tag !== undefined) {
        if (body.tag !== '' && TAGS.indexOf(body.tag) < 0) throw userError_('Unknown tag.');
        next[6] = body.tag;
      }
      if (body.priority !== undefined) {
        if (body.priority !== '' && PRIORITIES.indexOf(body.priority) < 0) throw userError_('Unknown priority.');
        next[7] = body.priority;
      }
      next[5] = now;
      s.features.getRange(row, 1, 1, FEATURE_HEADERS.length).setValues([next]);
      return { id: body.id };
    }

    case 'delete_feature': {
      var frow = findRow_(s.features, body.id);
      if (!frow) return { id: body.id };
      // Remove this feature's people first, bottom-up so row numbers stay valid.
      var people = rows_(s.people, PEOPLE_HEADERS);
      for (var i = people.length - 1; i >= 0; i--) {
        if (String(people[i].feature_id) === String(body.id)) s.people.deleteRow(people[i]._row);
      }
      s.features.deleteRow(frow);
      return { id: body.id };
    }

    case 'add_person': {
      if (!findRow_(s.features, body.feature_id)) throw userError_('That feature is no longer in the sheet. Refresh the page.');
      var name = safe_(body.name, MAX.name, 'Name');
      var email = safe_(body.email, MAX.email, 'Email').toLowerCase();
      if (!name && !email) throw userError_('Add a name or an email.');
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw userError_('That email looks incomplete.');
      if (email) {
        var dup = rows_(s.people, PEOPLE_HEADERS).some(function (p) {
          return String(p.feature_id) === String(body.feature_id) && String(p.email).toLowerCase() === email;
        });
        if (dup) throw userError_(email + ' is already on this feature.');
      }
      var pid = newId_();
      s.people.appendRow([pid, body.feature_id, name, email, now]);
      touch_(s.features, body.feature_id, now);
      return { id: pid };
    }

    case 'remove_person': {
      var prow = findRow_(s.people, body.id);
      if (prow) {
        var fid = s.people.getRange(prow, 2).getValue();
        s.people.deleteRow(prow);
        touch_(s.features, fid, now);
      }
      return { id: body.id };
    }

    default:
      throw userError_('Unknown action.');
  }
}

function touch_(sheet, featureId, now) {
  var row = findRow_(sheet, featureId);
  if (row) sheet.getRange(row, 6).setValue(now);
}
