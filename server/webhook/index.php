<?php
/**
 * VMM CRM — PHP Webhook Router
 * Drop this file + .htaccess into /webhook/ on vmm.openmindservices.in
 * Replaces all n8n workflows for core CRM operations.
 */

// ── CORS ──────────────────────────────────────────────────────────────────────
$allowed = ['https://inder20216.github.io', 'https://crmvmm.openmindservices.in', 'http://localhost:5173', 'http://localhost:5174'];
$origin  = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowed)) {
    header("Access-Control-Allow-Origin: $origin");
} else {
    header("Access-Control-Allow-Origin: https://inder20216.github.io");
}
header("Access-Control-Allow-Methods: GET, POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization");
header("Content-Type: application/json; charset=utf-8");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(200); exit; }

// ── DB ────────────────────────────────────────────────────────────────────────
require_once __DIR__ . '/../common/constraints/dbconfig.php';
$db = mysqli_connect(constant('dbhost'), constant('dbusername'), constant('dbpassword'), constant('dbname'));
if (!$db) { http_response_code(500); echo json_encode(['success'=>false,'error'=>'DB connection failed']); exit; }
mysqli_select_db($db, 'vmmdb');
mysqli_set_charset($db, 'utf8mb4');
$px = 'vmm_';

// ── Helpers ───────────────────────────────────────────────────────────────────
function ok($data = [])  { echo json_encode(array_merge(['success'=>true], $data)); exit; }
function fail($msg, $code = 400) { http_response_code($code); echo json_encode(['success'=>false,'error'=>$msg]); exit; }
function e($db, $v)       { return mysqli_real_escape_string($db, (string)($v ?? '')); }
function q($db, $sql)     { $r = mysqli_query($db, $sql); if (!$r) throw new Exception(mysqli_error($db)); return $r; }
function rows($db, $sql)  { $r = q($db,$sql); $a=[]; while($row=mysqli_fetch_assoc($r)) $a[]=$row; mysqli_free_result($r); return $a; }
function row($db, $sql)   { $r = q($db,$sql); $row = mysqli_fetch_assoc($r); mysqli_free_result($r); return $row ?: null; }
function now_()           { return date('Y-m-d H:i:s'); }
function ensureCols($db, $table, $cols) {
    $existing = [];
    $r = q($db, "SHOW COLUMNS FROM `$table`");
    while ($row = mysqli_fetch_assoc($r)) $existing[] = $row['Field'];
    foreach ($cols as $name => $def) {
        if (!in_array($name, $existing, true)) q($db, "ALTER TABLE `$table` ADD COLUMN `$name` $def");
    }
    return $existing;
}
function tableFields($db, $table) {
    $fields = [];
    $r = q($db, "SHOW COLUMNS FROM `$table`");
    while ($row = mysqli_fetch_assoc($r)) $fields[] = $row['Field'];
    return $fields;
}
function insertAvailable($db, $table, $data) {
    $fields = tableFields($db, $table);
    $cols = []; $vals = [];
    foreach ($data as $k => $v) {
        if (!in_array($k, $fields, true)) continue;
        $cols[] = "`$k`";
        $vals[] = ($v === null || $v === '') ? 'NULL' : "'" . e($db, $v) . "'";
    }
    q($db, "INSERT INTO `$table` (" . implode(',', $cols) . ") VALUES (" . implode(',', $vals) . ")");
    return mysqli_insert_id($db);
}
function tableExistsIn($db, $schema, $table) {
    $schema = mysqli_real_escape_string($db, $schema);
    $table  = mysqli_real_escape_string($db, $table);
    $r = mysqli_query($db, "SHOW TABLES FROM `$schema` LIKE '$table'");
    return $r && mysqli_num_rows($r) > 0;
}
function sqlList($db, $values) {
    return implode(',', array_map(function ($v) use ($db) {
        return ($v === null || $v === '') ? 'NULL' : "'" . e($db, $v) . "'";
    }, $values));
}
// Normalised phone key for SQL joins: strips separators/country code and keeps
// the last 10 digits, so +91XXXXXXXXXX, 0XXXXXXXXXX and XXXXXXXXXX all match.
function phoneKeySql($col) {
    $d = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE($col,''),' ',''),'-',''),'+',''),'(',''),')','')";
    return "IF(LENGTH($d)>=10, RIGHT($d,10), '')";
}

// LEFT JOIN snippet: resolve a normalised phone to a name from the SQL employee master.
// Checks both primary and alternative mobile numbers so either format yields a name.
function contactNameLookupJoin($alias, $callKey) {
    $mobileKey = phoneKeySql('mobileno');
    $altKey    = phoneKeySql('alternative');
    return "LEFT JOIN (
        SELECT pkey, MAX(name) AS name FROM (
            SELECT $mobileKey AS pkey, name
            FROM vmmdb.vmm_employees
            WHERE is_deleted = 'No' AND name IS NOT NULL AND name <> ''
            UNION ALL
            SELECT $altKey AS pkey, name
            FROM vmmdb.vmm_employees
            WHERE is_deleted = 'No' AND name IS NOT NULL AND name <> ''
              AND alternative IS NOT NULL AND alternative <> ''
        ) n GROUP BY pkey
    ) {$alias} ON {$alias}.pkey = {$callKey};
}

// ── Route ─────────────────────────────────────────────────────────────────────
$uri    = trim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/');
$parts  = explode('/', $uri);
$action = end($parts); // e.g. vmm-log-complaint
$body   = json_decode(file_get_contents('php://input'), true) ?? [];
$GET    = $_GET;
$METHOD = $_SERVER['REQUEST_METHOD'];


try {
    switch ($action) {

    // ── Reference data ────────────────────────────────────────────────────────
    case 'vmm-sp-products':
        $r = rows($db, "SELECT id, name, shortName FROM {$px}products WHERE is_deleted='No' AND status='1' ORDER BY name");
        ok(['products' => $r]);

    case 'vmm-sp-natures':
        $npF = ensureCols($db, "{$px}natureofproblem", ['type' => 'VARCHAR(255) NULL AFTER name', 'tat_days' => 'INT NULL AFTER type']);
        $r = rows($db, "SELECT id, name, name as nature,
            " . (in_array('type', $npF, true) ? 'type' : "NULL as type") . ",
            " . (in_array('tat_days', $npF, true) ? 'tat_days' : "NULL as tat_days") . "
            FROM {$px}natureofproblem WHERE is_deleted='No' ORDER BY name");
        ok(['natures' => $r]);

    case 'vmm-sp-delay-reasons':
        // All delay reasons live in vmm_delayreasons: pid=0 = top-level, pid>0 = sub-reason of that parent.
        $r = rows($db, "SELECT id, name, tat FROM {$px}delayreasons WHERE pid=0 AND is_deleted='No' ORDER BY name");
        $s = rows($db, "SELECT id, pid AS reasonid, name FROM {$px}delayreasons WHERE pid>0 AND is_deleted='No' ORDER BY name");
        ok(['reasons' => $r, 'subReasons' => $s]);

    case 'vmm-master-data':
        // One call for all master data in the Settings-page shape
        $npF = ensureCols($db, "{$px}natureofproblem", ['type' => 'VARCHAR(255) NULL AFTER name', 'tat_days' => 'INT NULL AFTER type']);
        $natures = rows($db, "SELECT id, name as nature,
            " . (in_array('type', $npF, true) ? 'type' : "NULL as type") . ",
            " . (in_array('tat_days', $npF, true) ? 'tat_days' : "NULL as tat_days") . "
            FROM {$px}natureofproblem WHERE is_deleted='No' ORDER BY name");
        $complaintTypes = array_values(array_unique(array_filter(array_map(fn($n) => $n['type'], $natures))));
        $dr = rows($db, "SELECT id, name, tat FROM {$px}delayreasons WHERE pid=0 AND is_deleted='No' ORDER BY name");
        $sub = rows($db, "SELECT id, pid AS reasonid, name FROM {$px}delayreasons WHERE pid>0 AND is_deleted='No' ORDER BY name");
        $grouped = [];
        foreach ($dr as $main) {
            $subs = array_values(array_filter($sub, fn($x) => (int)$x['reasonid'] === (int)$main['id']));
            if (!$subs) continue;
            $grouped[$main['name']] = array_map(fn($x) => ['label' => $x['name'], 'tat' => $main['tat'] !== null ? (int)$main['tat'] : null], $subs);
        }
        ok(['natures' => $natures, 'complaintTypes' => $complaintTypes, 'delayReasons' => $grouped]);

    case 'vmm-master-save':
        if ($METHOD !== 'POST') fail('POST required');
        $sheet   = e($db, $body['sheet']   ?? '');
        $action  = e($db, $body['action']  ?? 'create');
        $row     = $body['row']            ?? [];
        if (!$sheet || !is_array($row)) fail('sheet and row required');

        if ($sheet === 'Nature') {
            $nature = e($db, $row['nature'] ?? '');
            if (!$nature) fail('nature required');
            $type  = e($db, $row['type']    ?? 'Repair');
            $tat   = (isset($row['tatDays']) && $row['tatDays'] !== '' && $row['tatDays'] !== null) ? (int)$row['tatDays'] : null;
            if ($action === 'delete') {
                q($db, "UPDATE {$px}natureofproblem SET is_deleted='Yes' WHERE name='$nature'");
            } else {
                ensureCols($db, "{$px}natureofproblem", ['type' => 'VARCHAR(255) NULL', 'tat_days' => 'INT NULL']);
                $exists = row($db, "SELECT id FROM {$px}natureofproblem WHERE name='$nature' AND is_deleted='No' LIMIT 1");
                if ($exists) {
                    q($db, "UPDATE {$px}natureofproblem SET type='$type', tat_days=" . ($tat === null ? 'NULL' : $tat) . ", is_deleted='No' WHERE name='$nature'");
                } else {
                    insertAvailable($db, "{$px}natureofproblem", ['name' => $nature, 'type' => $type, 'tat_days' => $tat, 'is_deleted' => 'No', 'status' => 1, 'created' => now_(), 'updated' => now_()]);
                }
            }
            ok();

        } elseif ($sheet === 'ComplaintType') {
            // single-value type lives on the nature row; nothing extra to persist
            ok();

        } elseif ($sheet === 'DelayReason') {
            $main  = e($db, $row['main']  ?? '');
            $label = e($db, $row['label'] ?? '');
            if (!$main) fail('main required');
            $tat = (isset($row['tat']) && $row['tat'] !== '' && $row['tat'] !== null) ? (int)$row['tat'] : null;
            if ($action === 'delete') {
                $dm = row($db, "SELECT id FROM {$px}delayreasons WHERE name='$main' AND is_deleted='No' LIMIT 1");
                if ($dm) {
                    if ($label) {
                        q($db, "UPDATE {$px}subdelayreasons SET is_deleted='Yes' WHERE reasonid={$dm['id']} AND name='$label'");
                    } else {
                        q($db, "UPDATE {$px}subdelayreasons SET is_deleted='Yes' WHERE reasonid={$dm['id']}");
                        q($db, "UPDATE {$px}delayreasons SET is_deleted='Yes' WHERE id={$dm['id']}");
                    }
                }
            } else {
                if (!$label) fail('label required for delay reason');
                $dm = row($db, "SELECT id FROM {$px}delayreasons WHERE name='$main' AND is_deleted='No' LIMIT 1");
                if (!$dm) {
                    insertAvailable($db, "{$px}delayreasons", ['name' => $main, 'tat' => $tat, 'is_deleted' => 'No', 'status' => 1, 'created' => now_(), 'updated' => now_()]);
                    $dm = row($db, "SELECT id FROM {$px}delayreasons WHERE name='$main' AND is_deleted='No' LIMIT 1");
                } else {
                    q($db, "UPDATE {$px}delayreasons SET tat=" . ($tat === null ? 'NULL' : $tat) . ", is_deleted='No' WHERE id={$dm['id']}");
                }
                $sub = row($db, "SELECT id FROM {$px}subdelayreasons WHERE reasonid={$dm['id']} AND name='$label' AND is_deleted='No' LIMIT 1");
                if ($sub) {
                    q($db, "UPDATE {$px}subdelayreasons SET is_deleted='No' WHERE id={$sub['id']}");
                } else {
                    insertAvailable($db, "{$px}subdelayreasons", ['reasonid' => $dm['id'], 'name' => $label, 'is_deleted' => 'No', 'status' => 1, 'created' => now_(), 'updated' => now_()]);
                }
            }
            ok();

        } else {
            fail("Unknown sheet: $sheet", 404);
        }

    // ── AMC vendor management (production vmmdb) ─────────────────────────────
    case 'vmm-amc-vendors':
        $r = rows($db, "SELECT store_code       AS storeCode,
                               store_name       AS storeName,
                               service_type     AS serviceType,
                               vendor_name      AS vendorName,
                               vendor_email     AS vendorEmail,
                               vendor_phone     AS vendorPhone
                        FROM vmmdb.vmm_amc_vendors
                        WHERE is_active = 1
                        ORDER BY FIELD(service_type, 'AC AMC', 'Lift AMC', 'Pest Control AMC'), store_code");
        foreach ($r as &$x) { $x['id'] = $x['serviceType'] . '|' . $x['storeCode']; }
        unset($x);
        ok(['rows' => $r, 'source' => 'vmmdb.vmm_amc_vendors']);

    case 'vmm-amc-vendor-save':
        if ($METHOD !== 'POST') fail('POST required');
        $storeCode   = strtoupper(trim($body['storeCode']   ?? ''));
        $serviceType = trim($body['serviceType'] ?? '');
        $vendorName  = trim($body['vendorName']  ?? '');
        if (!$storeCode || !in_array($serviceType, ['AC AMC', 'Lift AMC', 'Pest Control AMC'], true) || !$vendorName) {
            fail('storeCode, serviceType and vendorName are required');
        }
        $storeName   = $body['storeName']   ?? null;
        $vendorEmail = $body['vendorEmail'] ?? null;
        $vendorPhone = $body['vendorPhone'] ?? null;
        $stmt = mysqli_prepare($db, "UPDATE vmmdb.vmm_amc_vendors
            SET store_name = ?, vendor_name = ?, vendor_email = ?, vendor_phone = ?, updated_at = NOW()
            WHERE store_code = ? AND service_type = ?");
        if (!$stmt) fail('Could not prepare AMC update');
        mysqli_stmt_bind_param($stmt, 'ssssss', $storeName, $vendorName, $vendorEmail, $vendorPhone, $storeCode, $serviceType);
        mysqli_stmt_execute($stmt);
        if (mysqli_stmt_affected_rows($stmt) === 0) {
            mysqli_stmt_close($stmt);
            fail('AMC vendor row not found', 404);
        }
        mysqli_stmt_close($stmt);
        ok(['row' => [
            'id'          => $serviceType . '|' . $storeCode,
            'storeCode'   => $storeCode,
            'storeName'   => $storeName,
            'serviceType' => $serviceType,
            'vendorName'  => $vendorName,
            'vendorEmail' => $vendorEmail,
            'vendorPhone' => $vendorPhone,
        ]]);

    case 'vmm-amc-vendors-import':
        if ($METHOD !== 'POST') fail('POST required');
        $input = is_array($body['rows'] ?? null) ? $body['rows'] : [];
        $values = [];
        foreach ($input as $row) {
            $storeCode   = strtoupper(trim((string)($row['storeCode']   ?? '')));
            $serviceType = trim((string)($row['serviceType'] ?? ''));
            $vendorName  = trim((string)($row['vendorName']  ?? ''));
            if (!$storeCode || !in_array($serviceType, ['AC AMC', 'Lift AMC', 'Pest Control AMC'], true) || !$vendorName) continue;
            $values[] = '(' . sqlList($db, [
                $storeCode,
                $row['storeName']   ?? null,
                $serviceType,
                $vendorName,
                $row['vendorEmail'] ?? null,
                $row['vendorPhone'] ?? null,
            ]) . ')';
        }
        if (!$values) fail('No valid rows to import');
        q($db, "INSERT INTO vmmdb.vmm_amc_vendors
                    (store_code, store_name, service_type, vendor_name, vendor_email, vendor_phone, is_active)
                VALUES " . implode(',', $values) . "
                ON DUPLICATE KEY UPDATE
                    store_name   = COALESCE(NULLIF(VALUES(store_name), ''), store_name),
                    vendor_name  = VALUES(vendor_name),
                    vendor_email = COALESCE(NULLIF(VALUES(vendor_email), ''), vendor_email),
                    vendor_phone = COALESCE(NULLIF(VALUES(vendor_phone), ''), vendor_phone),
                    is_active    = 1,
                    updated_at   = NOW()");
        ok(['imported' => count($values)]);

    // ── Warranty / OEM vendor master (production vmmdb) ────────────────────────
    case 'vmm-warranty-vendors':
        if (!tableExistsIn($db, 'vmmdb', 'vmm_warranty_vendors')) {
            fail('vmm_warranty_vendors is not installed — run docs/sql/vmm_warranty_vendors.sql', 503);
        }
        $r = rows($db, "SELECT id, vendor_name AS vendorName, vendor_email AS vendorEmail,
                               vendor_phone AS vendorPhone, aliases, source
                        FROM vmmdb.vmm_warranty_vendors
                        WHERE is_active = 1
                        ORDER BY vendor_name");
        foreach ($r as &$x) {
            $x['aliases'] = ($x['aliases'] === null || $x['aliases'] === '')
                ? []
                : array_values(array_filter(array_map('trim', explode(',', $x['aliases']))));
        }
        unset($x);
        ok(['rows' => $r, 'source' => 'vmmdb.vmm_warranty_vendors']);

    case 'vmm-warranty-vendor-save':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_warranty_vendors')) {
            fail('vmm_warranty_vendors is not installed — run docs/sql/vmm_warranty_vendors.sql', 503);
        }
        $vendorName = trim((string)($body['vendorName'] ?? ''));
        if (!$vendorName) fail('vendorName is required');
        $aliases = is_array($body['aliases'] ?? null)
            ? implode(',', $body['aliases'])
            : (string)($body['aliases'] ?? '');
        $vendorEmail = $body['vendorEmail'] ?? null;
        $vendorPhone = $body['vendorPhone'] ?? null;
        $source      = $body['source'] ?? 'Manual edit';
        q($db, "INSERT INTO vmmdb.vmm_warranty_vendors
                    (vendor_name, vendor_email, vendor_phone, aliases, source, is_active)
                VALUES (" . sqlList($db, [$vendorName, $vendorEmail, $vendorPhone, $aliases, $source]) . ", 1)
                ON DUPLICATE KEY UPDATE
                    vendor_email = COALESCE(NULLIF(VALUES(vendor_email), ''), vendor_email),
                    vendor_phone = COALESCE(NULLIF(VALUES(vendor_phone), ''), vendor_phone),
                    aliases      = COALESCE(NULLIF(VALUES(aliases), ''), aliases),
                    source       = VALUES(source),
                    is_active    = 1,
                    updated_at   = NOW()");
        ok(['row' => [
            'id'          => $body['id'] ?? $vendorName,
            'vendorName'  => $vendorName,
            'vendorEmail' => $vendorEmail,
            'vendorPhone' => $vendorPhone,
            'aliases'     => is_array($body['aliases'] ?? null) ? $body['aliases'] : [],
            'source'      => $source,
        ]]);

    case 'vmm-warranty-vendors-import':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_warranty_vendors')) {
            fail('vmm_warranty_vendors is not installed — run docs/sql/vmm_warranty_vendors.sql', 503);
        }
        $input = is_array($body['rows'] ?? null) ? $body['rows'] : [];
        $values = [];
        foreach ($input as $row) {
            $vendorName = trim((string)($row['vendorName'] ?? ''));
            if (!$vendorName) continue;
            $aliases = is_array($row['aliases'] ?? null)
                ? implode(',', $row['aliases'])
                : (string)($row['aliases'] ?? '');
            $values[] = '(' . sqlList($db, [
                $vendorName,
                $row['vendorEmail'] ?? null,
                $row['vendorPhone'] ?? null,
                $aliases,
                $row['source'] ?? 'CSV import',
            ]) . ', 1)';
        }
        if (!$values) fail('No valid rows to import');
        q($db, "INSERT INTO vmmdb.vmm_warranty_vendors
                    (vendor_name, vendor_email, vendor_phone, aliases, source, is_active)
                VALUES " . implode(',', $values) . "
                ON DUPLICATE KEY UPDATE
                    vendor_email = COALESCE(NULLIF(VALUES(vendor_email), ''), vendor_email),
                    vendor_phone = COALESCE(NULLIF(VALUES(vendor_phone), ''), vendor_phone),
                    aliases      = COALESCE(NULLIF(VALUES(aliases), ''), aliases),
                    source       = VALUES(source),
                    is_active    = 1,
                    updated_at   = NOW()");
        ok(['imported' => count($values)]);

    // ── Store Vendor Master (unified: AC / Lift / Pest / Sensormatic / Fire) ──────
    case 'vmm-sv-list':
        if (!tableExistsIn($db, 'vmmdb', 'vmm_store_vendors'))
            fail('vmm_store_vendors not installed — run docs/sql/vmm_store_vendors.sql', 503);
        $where = ["is_active = 1"];
        if (!empty($GET['product']))  $where[] = "product_type  = '" . e($db,$GET['product'])  . "'";
        if (!empty($GET['contract'])) $where[] = "contract_type = '" . e($db,$GET['contract']) . "'";
        if (!empty($GET['state']))    $where[] = "state         = '" . e($db,$GET['state'])    . "'";
        if (!empty($GET['search'])) {
            $s = e($db,$GET['search']);
            $where[] = "(store_code LIKE '%$s%' OR store_name LIKE '%$s%' OR vendor_name LIKE '%$s%' OR state LIKE '%$s%' OR region LIKE '%$s%')";
        }
        $wClause = implode(' AND ', $where);
        $r = rows($db, "SELECT id, store_code, store_name, state, region, product_type, contract_type,
                               vendor_name, vendor_email, vendor_contact, vendor_mobile,
                               amc_start, amc_end, notes, is_active, updated_at
                        FROM vmmdb.vmm_store_vendors
                        WHERE $wClause
                        ORDER BY product_type, state, store_code");
        ok(['rows' => $r, 'total' => count($r)]);

    case 'vmm-sv-save':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_store_vendors'))
            fail('vmm_store_vendors not installed — run docs/sql/vmm_store_vendors.sql', 503);
        $productType = trim((string)($body['product_type'] ?? ''));
        $vendorName  = trim((string)($body['vendor_name']  ?? ''));
        if (!$productType || !$vendorName) fail('product_type and vendor_name are required');
        $id = intval($body['id'] ?? 0);
        $fields = ['store_code','store_name','state','region','product_type','contract_type',
                   'vendor_name','vendor_email','vendor_contact','vendor_mobile','amc_start','amc_end','notes'];
        $sets = [];
        foreach ($fields as $f) {
            $v = $body[$f] ?? null;
            $sets[] = "`$f` = " . (($v === null || $v === '') ? 'NULL' : "'" . e($db,(string)$v) . "'");
        }
        $sets[] = "is_active = 1, updated_at = NOW()";
        $setSql = implode(', ', $sets);
        if ($id > 0) {
            q($db, "UPDATE vmmdb.vmm_store_vendors SET $setSql WHERE id = $id");
            ok(['id' => $id]);
        } else {
            q($db, "INSERT INTO vmmdb.vmm_store_vendors SET $setSql");
            ok(['id' => mysqli_insert_id($db)]);
        }

    case 'vmm-sv-delete':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_store_vendors'))
            fail('vmm_store_vendors not installed — run docs/sql/vmm_store_vendors.sql', 503);
        $id = intval($body['id'] ?? 0);
        if (!$id) fail('id required');
        q($db, "UPDATE vmmdb.vmm_store_vendors SET is_active=0, updated_at=NOW() WHERE id=$id");
        ok(['deleted' => $id]);

    case 'vmm-sv-import':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_store_vendors'))
            fail('vmm_store_vendors not installed — run docs/sql/vmm_store_vendors.sql', 503);
        $input = is_array($body['rows'] ?? null) ? $body['rows'] : [];
        if (!$input) fail('No rows provided');
        $inserted = 0; $updated = 0; $skipped = 0;
        foreach ($input as $row) {
            $pt = trim((string)($row['product_type'] ?? ''));
            $vn = trim((string)($row['vendor_name']  ?? ''));
            if (!$pt || !$vn) { $skipped++; continue; }
            $sc  = e($db, $row['store_code']    ?? '');
            $sn  = e($db, $row['store_name']    ?? '');
            $st  = e($db, $row['state']         ?? '');
            $reg = e($db, $row['region']        ?? '');
            $ct  = e($db, $row['contract_type'] ?? 'AMC');
            $vpt = e($db, $pt);
            $vnn = e($db, $vn);
            $ve  = e($db, $row['vendor_email']   ?? '');
            $vc  = e($db, $row['vendor_contact'] ?? '');
            $vm  = e($db, $row['vendor_mobile']  ?? '');
            $as  = e($db, $row['amc_start']      ?? '');
            $ae  = e($db, $row['amc_end']        ?? '');
            $nt  = e($db, $row['notes']          ?? '');
            $scVal  = $sc  ? "'$sc'"  : 'NULL';
            $snVal  = $sn  ? "'$sn'"  : 'NULL';
            $stVal  = $st  ? "'$st'"  : 'NULL';
            $regVal = $reg ? "'$reg'" : 'NULL';
            $veVal  = $ve  ? "'$ve'"  : 'NULL';
            $vcVal  = $vc  ? "'$vc'"  : 'NULL';
            $vmVal  = $vm  ? "'$vm'"  : 'NULL';
            $asVal  = $as  ? "'$as'"  : 'NULL';
            $aeVal  = $ae  ? "'$ae'"  : 'NULL';
            $ntVal  = $nt  ? "'$nt'"  : 'NULL';
            $r = mysqli_query($db,
                "INSERT INTO vmmdb.vmm_store_vendors
                    (store_code, store_name, state, region, product_type, contract_type,
                     vendor_name, vendor_email, vendor_contact, vendor_mobile, amc_start, amc_end, notes, is_active)
                 VALUES ($scVal,$snVal,$stVal,$regVal,'$vpt','$ct','$vnn',$veVal,$vcVal,$vmVal,$asVal,$aeVal,$ntVal,1)
                 ON DUPLICATE KEY UPDATE
                    store_name=COALESCE(NULLIF('$sn',''),store_name),
                    vendor_name='$vnn',
                    vendor_email=COALESCE(NULLIF('$ve',''),vendor_email),
                    vendor_contact=COALESCE(NULLIF('$vc',''),vendor_contact),
                    vendor_mobile=COALESCE(NULLIF('$vm',''),vendor_mobile),
                    amc_start=COALESCE(NULLIF('$as',''),amc_start),
                    amc_end=COALESCE(NULLIF('$ae',''),amc_end),
                    notes=COALESCE(NULLIF('$nt',''),notes),
                    is_active=1, updated_at=NOW()");
            if (!$r) { $skipped++; continue; }
            mysqli_affected_rows($db) === 1 ? $inserted++ : $updated++;
        }
        ok(['inserted' => $inserted, 'updated' => $updated, 'skipped' => $skipped]);

    case 'vmm-sv-for-store':
        if (!tableExistsIn($db, 'vmmdb', 'vmm_store_vendors'))
            fail('vmm_store_vendors not installed — run docs/sql/vmm_store_vendors.sql', 503);
        $sc = e($db, $GET['store']   ?? '');
        $pt = e($db, $GET['product'] ?? '');
        $ct = e($db, $GET['contract'] ?? 'AMC');
        if (!$sc || !$pt) fail('store and product are required');
        $r = row($db, "SELECT vendor_name, vendor_email, vendor_contact, vendor_mobile, amc_start, amc_end
                       FROM vmmdb.vmm_store_vendors
                       WHERE store_code='$sc' AND product_type='$pt' AND contract_type='$ct' AND is_active=1
                       LIMIT 1");
        ok(['vendor' => $r]);

    // ── Vendor Contacts — escalation matrix (vmm_vendor_contacts) ─────────────
    case 'vmm-vc-list':
        if (!tableExistsIn($db, 'vmmdb', 'vmm_vendor_contacts')) fail('vmm_vendor_contacts not found', 503);
        $where = ["is_active=1"];
        if (!empty($GET['vendor']))  $where[] = "vendor_name LIKE '%" . e($db,$GET['vendor'])  . "%'";
        if (!empty($GET['product'])) $where[] = "product_type='" . e($db,$GET['product']) . "'";
        if (!empty($GET['region']))  $where[] = "region='"        . e($db,$GET['region'])  . "'";
        if (!empty($GET['state']))   $where[] = "state='"         . e($db,$GET['state'])   . "'";
        if (!empty($GET['level']))   $where[] = "escalation_level=" . (int)$GET['level'];
        if (!empty($GET['search'])) {
            $s = e($db, $GET['search']);
            $where[] = "(vendor_name LIKE '%$s%' OR contact_name LIKE '%$s%' OR contact_email LIKE '%$s%' OR region LIKE '%$s%' OR state LIKE '%$s%')";
        }
        $w = implode(' AND ', $where);
        $r = rows($db, "SELECT * FROM vmmdb.vmm_vendor_contacts WHERE $w ORDER BY vendor_name, product_type, escalation_level, region, state");
        ok(['rows' => $r, 'total' => count($r)]);

    case 'vmm-vc-save':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_vendor_contacts')) fail('vmm_vendor_contacts not found', 503);
        $id          = (int)($body['id'] ?? 0);
        $vendor_name = trim($body['vendor_name'] ?? '');
        $product_type= trim($body['product_type'] ?? '');
        if (!$vendor_name || !$product_type) fail('vendor_name and product_type are required');
        $fields = ['vendor_name','product_type','region','state','city','escalation_level',
                   'contact_name','contact_role','contact_email','contact_mobile','contact_phone','notes'];
        if ($id) {
            $sets = [];
            foreach ($fields as $f) {
                $v = $body[$f] ?? null;
                $sets[] = "`$f`=" . ($v === null || $v === '' ? 'NULL' : "'" . e($db,$v) . "'");
            }
            $sets[] = "updated_at=NOW()";
            q($db, "UPDATE vmmdb.vmm_vendor_contacts SET " . implode(',', $sets) . " WHERE id=$id");
            ok(['id' => $id]);
        } else {
            $data = ['is_active' => 1];
            foreach ($fields as $f) $data[$f] = $body[$f] ?? null;
            $id = insertAvailable($db, 'vmm_vendor_contacts', $data);
            ok(['id' => $id]);
        }

    case 'vmm-vc-delete':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_vendor_contacts')) fail('vmm_vendor_contacts not found', 503);
        $id = (int)($body['id'] ?? 0);
        if (!$id) fail('id required');
        q($db, "UPDATE vmmdb.vmm_vendor_contacts SET is_active=0 WHERE id=$id");
        ok(['deleted' => $id]);

    case 'vmm-vc-import':
        if ($METHOD !== 'POST') fail('POST required');
        if (!tableExistsIn($db, 'vmmdb', 'vmm_vendor_contacts')) fail('vmm_vendor_contacts not found', 503);
        $rows_in  = $body['rows'] ?? [];
        if (!is_array($rows_in) || !count($rows_in)) fail('rows array required');
        $inserted = 0; $updated = 0; $skipped = 0;
        $fields   = ['vendor_name','product_type','region','state','city','escalation_level',
                     'contact_name','contact_role','contact_email','contact_mobile','contact_phone','notes'];
        foreach ($rows_in as $row_in) {
            $vn = trim($row_in['vendor_name'] ?? '');
            $pt = trim($row_in['product_type'] ?? '');
            if (!$vn || !$pt) { $skipped++; continue; }
            $lvl = (int)($row_in['escalation_level'] ?? 1);
            $rgn = trim($row_in['region'] ?? '');
            $st  = trim($row_in['state']  ?? '');
            $cn  = trim($row_in['contact_name'] ?? '');
            $existing = row($db, "SELECT id FROM vmmdb.vmm_vendor_contacts
                WHERE vendor_name='" . e($db,$vn) . "' AND product_type='" . e($db,$pt) . "'
                  AND escalation_level=$lvl AND region='" . e($db,$rgn) . "' AND state='" . e($db,$st) . "'
                  AND contact_name='" . e($db,$cn) . "' LIMIT 1");
            if ($existing) {
                $sets = [];
                foreach ($fields as $f) {
                    $v = $row_in[$f] ?? null;
                    $sets[] = "`$f`=" . ($v === null || $v === '' ? 'NULL' : "'" . e($db,$v) . "'");
                }
                $sets[] = "is_active=1"; $sets[] = "updated_at=NOW()";
                q($db, "UPDATE vmmdb.vmm_vendor_contacts SET " . implode(',', $sets) . " WHERE id={$existing['id']}");
                $updated++;
            } else {
                $data = ['is_active' => 1];
                foreach ($fields as $f) $data[$f] = $row_in[$f] ?? null;
                insertAvailable($db, 'vmm_vendor_contacts', $data);
                $inserted++;
            }
        }
        ok(['inserted' => $inserted, 'updated' => $updated, 'skipped' => $skipped]);

    // ── Missed Calls — call event capture (from DialerPanel show_dialer / hide_dialer) ──
    // Mirrors how PSRI's n8n call_log_upsert webhook works, but in PHP.
    // 'started' writes a pending row; 'ended' enriches via SparkTG agent-recent-calls
    // then marks status='enriched'. vmm-missed-calls reads only enriched rows.
    case 'vmm-call-event':
        if ($METHOD !== 'POST') fail('POST required');

        $evType    = (string)($body['event']      ?? '');
        $callId    = e($db, $body['callId']        ?? '');
        $agentEmail = e($db, $body['agentEmail']   ?? '');

        if (!$callId) fail('callId required');

        if ($evType === 'started') {
            $evPhone = e($db, $body['phone']       ?? '');
            $evDir   = e($db, $body['direction']   ?? '');
            $evAt    = e($db, $body['startedAt']   ?? date('Y-m-d H:i:s'));
            // Upsert — a duplicate show_dialer for the same callId is harmless
            $existing = row($db, "SELECT id FROM vmmdb.vmm_call_logs WHERE call_txn_id='$callId' LIMIT 1");
            if (!$existing) {
                q($db, "INSERT INTO vmmdb.vmm_call_logs (call_txn_id, direction, phone, agent_email, status, started_at)
                        VALUES ('$callId','$evDir','$evPhone','$agentEmail','pending','$evAt')");
            }
            ok(['written' => 'started']);
        }

        if ($evType === 'ended') {
            $evEndAt = e($db, $body['endedAt'] ?? date('Y-m-d H:i:s'));

            // ── SparkTG enrichment ───────────────────────────────────────────────
            // Query SparkTG's agent-recent-calls to get real disposition + duration.
            // Credentials are defined in dbconfig.php as constants — never hardcoded here.
            // Endpoint format confirmed from PSRI/sparktg.php (live-tested 2026-10-16):
            //   GET https://telephonycloud.co.in/api/v1/agent-recent-calls
            //       ?recent_txn_id={callId}&svc-id={serviceId}
            //   Authorization: Basic base64(account_id:api_key)
            $stgUser = defined('SPARKTG_ACCOUNT_ID') ? constant('SPARKTG_ACCOUNT_ID') : '';
            $stgPass = defined('SPARKTG_API_KEY')    ? constant('SPARKTG_API_KEY')    : '';
            $stgSvc  = defined('SPARKTG_SVC_ID')     ? constant('SPARKTG_SVC_ID')     : '';

            $disp    = '';
            $durSec  = 0;

            if ($stgUser && $stgPass) {
                $stgUrl = 'https://telephonycloud.co.in/api/v1/agent-recent-calls'
                        . '?recent_txn_id=' . rawurlencode($callId)
                        . '&svc-id='        . rawurlencode($stgSvc);
                $authHeader = 'Authorization: Basic ' . base64_encode($stgUser . ':' . $stgPass);
                $stgCtx = stream_context_create(['http' => [
                    'method'          => 'GET',
                    'header'          => $authHeader . "\r\n",
                    'timeout'         => 10,
                    'ignore_errors'   => true,
                ]]);
                $stgRaw = @file_get_contents($stgUrl, false, $stgCtx);
                if ($stgRaw) {
                    $stgData = json_decode($stgRaw, true);
                    $records = [];
                    if (is_array($stgData)) {
                        if (isset($stgData['data'])    && is_array($stgData['data']))    $records = $stgData['data'];
                        elseif (isset($stgData['records']) && is_array($stgData['records'])) $records = $stgData['records'];
                        elseif (isset($stgData[0]))                                           $records = $stgData;
                    }
                    foreach ($records as $r) {
                        if (!is_array($r)) continue;
                        $xnid = (string)($r['xnid'] ?? $r['id'] ?? $r['callTxnId'] ?? '');
                        if ($xnid !== $callId) continue;
                        $disp   = (string)($r['disposition'] ?? $r['call_status'] ?? $r['status'] ?? '');
                        $durSec = (int)($r['duration_seconds'] ?? $r['duration'] ?? $r['talk_time'] ?? $r['call_duration'] ?? 0);
                        break;
                    }
                }
            }

            $dispE   = e($db, $disp);
            $durSecI = (int)$durSec;
            q($db, "UPDATE vmmdb.vmm_call_logs SET
                        status='enriched', disposition='$dispE',
                        duration_seconds=$durSecI, ended_at='$evEndAt'
                    WHERE call_txn_id='$callId'");
            ok(['written' => 'ended', 'enriched' => ($stgUser && $stgPass)]);
        }

        fail('event must be started or ended');

    // ── Missed Calls — Recent Missed / 2nd / 3rd / 4th ────────────────────────
    // Reads all call-log rows (pending widget rows included) and mirrors
    // src/utils/missedCalls.js. A connected call clears the streak; a fourth
    // failed callback drops the number from every round.
    case 'vmm-missed-calls':
        // Ensure call_logs table exists before querying
        if (!tableExistsIn($db, 'vmmdb', 'vmm_call_logs')) {
            ok(['calls' => [], 'total' => 0]);
        }

        // 15-day lookback, ordered with a stable id tie-break so the client and
        // server see callbacks in the same order.
        $mcCallKey = phoneKeySql('cl.phone');
        $mcLookup  = contactNameLookupJoin('x', $mcCallKey);
        $mcRows = rows($db, "SELECT cl.id, cl.phone, cl.direction, cl.disposition,
                                      cl.duration_seconds, cl.started_at,
                                      x.name AS contact_name
                               FROM vmmdb.vmm_call_logs cl
                               $mcLookup
                               WHERE cl.phone != ''
                                 AND cl.started_at >= DATE_SUB(NOW(), INTERVAL 15 DAY)
                               ORDER BY cl.started_at ASC, cl.id ASC");

        // Mirror missedPhoneKey(), missed-disposition and connected-call rules
        // from src/utils/missedCalls.js so client and server agree on stages.
        $mcPhoneKey = function($phone) {
            $digits = preg_replace('/\D+/', '', (string)$phone);
            if ($digits === '') return '';
            if (strlen($digits) === 12 && strpos($digits, '91') === 0) $digits = substr($digits, 2);
            if (strlen($digits) === 11 && strpos($digits, '0') === 0) $digits = substr($digits, 1);
            return strlen($digits) < 10 ? str_pad($digits, 10, '0', STR_PAD_LEFT) : $digits;
        };
        $mcMissedRe = '/no[\s_-]*answer|not\s+answer(?:ed)?|unanswer|missed|failed|busy|reject|declin|abandon|answering\s+machine|voicemail|voice\s+mail|hang\s*up/i';
        $mcConnectedRe = '/answer(?:ed)?|connect(?:ed)?|completed|success/i';

        $mcByPhone = [];
        foreach ($mcRows as $r) {
            $key = $mcPhoneKey($r['phone'] ?? '');
            if ($key === '') continue;
            $mcByPhone[$key][] = $r;
        }

        $mcResults = [];
        $MC_MAX_ATTEMPTS = 4;

        foreach ($mcByPhone as $mcPhone => $mcCalls) {
            $streakStart = null;
            $attempts    = 0;
            foreach ($mcCalls as $c) {
                $disp = (string)($c['disposition'] ?? '');
                $explicitlyMissed = (bool) preg_match($mcMissedRe, $disp);
                $connected = !$explicitlyMissed && (
                    (bool) preg_match($mcConnectedRe, $disp) ||
                    (int)($c['duration_seconds'] ?? 0) > 0
                );

                if ($connected) {
                    $streakStart = null;
                    $attempts    = 0;
                    continue;
                }
                $direction = strtolower((string)($c['direction'] ?? ''));
                if ($direction === 'inbound') {
                    $streakStart = $c;
                    $attempts    = 0;
                } elseif ($direction === 'outbound' && $streakStart !== null) {
                    $attempts++;
                    if ($attempts >= $MC_MAX_ATTEMPTS) {
                        $streakStart = null;
                        $attempts    = 0;
                    }
                }
            }

            if ($streakStart === null) continue;

            $rawPhone = (string)$streakStart['phone'];
            $outPhone = $rawPhone !== '' && strlen($rawPhone) < 10 ? ('+91' . $rawPhone) : $rawPhone;
            $stage = min($attempts + 1, 4);

            $mcResults[] = [
                'phone'       => $outPhone,
                'stage'       => $stage,
                'missedSince' => $streakStart['started_at'],
                'contactName' => $streakStart['contact_name'] ?? '',
            ];
        }
        ok(['calls' => $mcResults, 'total' => count($mcResults)]);

    // ── Cross-agent claim coordination (3-min TTL, same as PSRI MISSED_CALL_CLAIM_TTL_SECONDS=180) ──
    case 'vmm-missed-call-claims':
        $claims = rows($db, "SELECT phone, agent_id, agent_name, claimed_at
                             FROM vmmdb.vmm_missed_call_claims
                             WHERE claimed_at >= DATE_SUB(NOW(), INTERVAL 180 SECOND)");
        ok(['claims' => $claims]);

    case 'vmm-claim-missed-call':
        if ($METHOD !== 'POST') fail('POST required');
        $clPhone     = e($db, $body['phone']     ?? '');
        $clAgentId   = e($db, $body['agentId']   ?? '');
        $clAgentName = e($db, $body['agentName'] ?? '');
        if (!$clPhone) fail('phone required');
        q($db, "INSERT INTO vmmdb.vmm_missed_call_claims (phone, agent_id, agent_name, claimed_at)
                VALUES ('$clPhone','$clAgentId','$clAgentName',NOW())
                ON DUPLICATE KEY UPDATE agent_id='$clAgentId', agent_name='$clAgentName', claimed_at=NOW()");
        ok(['claimed' => true]);

    // ── Call Logs — paginated list with filters ──────────────────────────────────
    case 'vmm-call-logs':
        // Ensure optional columns exist (added after initial table creation)
        $ensureCallCols = [
            'recording_url' => 'TEXT',
            'source'        => "VARCHAR(20) DEFAULT 'widget'",
            'called_number' => 'VARCHAR(30)',
        ];
        foreach ($ensureCallCols as $colName => $colDef) {
            $colExists = row($db, "SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA='vmmdb' AND TABLE_NAME='vmm_call_logs' AND COLUMN_NAME='$colName'");
            if (!($colExists['cnt'] ?? 0)) {
                q($db, "ALTER TABLE vmmdb.vmm_call_logs ADD COLUMN $colName $colDef");
            }
        }

        $clFrom   = e($db, $_GET['from']        ?? '');
        $clTo     = e($db, $_GET['to']          ?? '');
        $clDir    = e($db, $_GET['direction']   ?? '');
        $clDisp   = e($db, $_GET['disposition'] ?? '');
        $clQ      = e($db, $_GET['q']           ?? '');
        $clOffset = max(0,   (int)($_GET['offset'] ?? 0));
        $clLimit  = min(100, max(1, (int)($_GET['limit'] ?? 50)));

        $clWhere = ['1=1'];
        if ($clFrom) $clWhere[] = "DATE(started_at) >= '$clFrom'";
        if ($clTo)   $clWhere[] = "DATE(started_at) <= '$clTo'";
        if ($clDir)  $clWhere[] = "direction = '$clDir'";
        if ($clDisp === 'answered') $clWhere[] = "disposition LIKE '%answer%'";
        elseif ($clDisp === 'missed') $clWhere[] = "disposition NOT LIKE '%answer%'";
        if ($clQ)    $clWhere[] = "(phone LIKE '%$clQ%' OR agent_email LIKE '%$clQ%' OR call_txn_id LIKE '%$clQ%')";
        $clWh = implode(' AND ', $clWhere);

        $clTotal = (int)(row($db, "SELECT COUNT(*) AS cnt FROM vmmdb.vmm_call_logs WHERE $clWh")['cnt'] ?? 0);
        $clCallKey = phoneKeySql('cl.phone');
        $clLookup  = contactNameLookupJoin('x', $clCallKey);
        $clLogs  = rows($db, "SELECT cl.id, cl.call_txn_id, cl.direction, cl.phone, cl.called_number,
                                      cl.agent_email, cl.disposition, cl.duration_seconds,
                                      cl.started_at, cl.ended_at, cl.recording_url, cl.source,
                                      COALESCE(NULLIF(TRIM(u.name), ''), SUBSTRING_INDEX(cl.agent_email, '@', 1)) AS agent_name,
                                      x.name AS contact_name
                               FROM vmmdb.vmm_call_logs cl
                               LEFT JOIN vmmdb.vmm_users u ON LOWER(u.email) = LOWER(cl.agent_email)
                               $clLookup
                               WHERE $clWh
                               ORDER BY cl.started_at DESC, cl.id DESC
                               LIMIT $clLimit OFFSET $clOffset");
        ok(['logs' => $clLogs, 'total' => $clTotal]);

    // ── Call Stats — summary tiles ────────────────────────────────────────────
    case 'vmm-call-stats':
        $csFrom  = e($db, $_GET['from'] ?? '');
        $csTo    = e($db, $_GET['to']   ?? '');
        $csWhere = ['1=1'];
        if ($csFrom) $csWhere[] = "DATE(started_at) >= '$csFrom'";
        if ($csTo)   $csWhere[] = "DATE(started_at) <= '$csTo'";
        $csWh = implode(' AND ', $csWhere);

        $cs = row($db, "SELECT
            COUNT(*) AS total,
            SUM(direction='inbound')   AS inbound,
            SUM(direction='outbound')  AS outbound,
            SUM(disposition LIKE '%answer%') AS answered,
            SUM(disposition NOT LIKE '%answer%' OR disposition='' OR disposition IS NULL) AS missed,
            ROUND(AVG(CASE WHEN disposition LIKE '%answer%' AND duration_seconds > 0 THEN duration_seconds END)) AS avg_duration
            FROM vmmdb.vmm_call_logs WHERE $csWh");
        if ($cs) {
            $cs['total']        = (int)($cs['total']    ?? 0);
            $cs['inbound']      = (int)($cs['inbound']  ?? 0);
            $cs['outbound']     = (int)($cs['outbound'] ?? 0);
            $cs['answered']     = (int)($cs['answered'] ?? 0);
            $cs['missed']       = (int)($cs['missed']   ?? 0);
            $cs['avg_duration'] = (int)round((float)($cs['avg_duration'] ?? 0));
        }
        ok(['stats' => $cs ?: null]);

    // ── SparkTG Webhook — SparkTG POSTs each call here immediately after it ends ──
    // Webhook URL to register in SparkTG portal:
    //   https://crmvmm.openmindservices.in/webhook/vmm-sparktg-event?token=vmm2024
    // Token should also be set in dbconfig.php as: define('SPARKTG_WEBHOOK_TOKEN', 'vmm2024');
    // This is a server-to-server call — no browser/CORS involved.
    case 'vmm-sparktg-event':
        $wToken = defined('SPARKTG_WEBHOOK_TOKEN') ? constant('SPARKTG_WEBHOOK_TOKEN') : 'vmm2024';
        if ($wToken && ($_GET['token'] ?? '') !== $wToken) {
            http_response_code(401); echo json_encode(['error' => 'Bad token']); exit;
        }
        // Merge GET params + POST body — SparkTG may send data in either
        $wp = array_merge($_GET, is_array($body) ? $body : []);
        unset($wp['token']);

        // Normalize SparkTG field names.
        // Webhook confirmed fields (from Lots CRM live test 2026-11-20):
        //   callid, customer-number, call-type (incoming/outgoing), disposition (answered/missed),
        //   call-duration, start-time, end-time (IST wall-clock), recording-url, virtual-number, agent-number
        function wPick($r, $keys) {
            foreach ($keys as $k) {
                if (isset($r[$k]) && $r[$k] !== '' && $r[$k] !== null) return (string)$r[$k];
            }
            return '';
        }
        $wTxnId  = wPick($wp, ['callid','xnid','call_id','callId','id','callTxnId']);
        $wPhone  = wPick($wp, ['customer-number','customer_number','cli','caller','caller_number','phone','number','from','src','msisdn']);
        $wDir    = wPick($wp, ['call-type','call_type','call_direction','direction','type']);
        $wDisp   = wPick($wp, ['disposition','call_status','status','hangup_cause']);
        $wDur    = wPick($wp, ['call-duration','call_duration','duration','billsec','talk_time','talkTime']);
        $wStart  = wPick($wp, ['start-time','start_time','startTime','call_start','time','createdAt','created_at']);
        $wEnd    = wPick($wp, ['end-time','end_time','endTime','call_end']);
        $wRec    = wPick($wp, ['recording-url','recording_url','recordingUrl','recording','recording_link','file']);
        $wAgent  = wPick($wp, ['agent-number','agent_number','agent_name','agentName','receivedBy','agent','agent_id']);
        $wVirtual= wPick($wp, ['virtual-number','virtual_number','did','calledNumber','called_number']);

        if (!$wTxnId) ok(['skipped' => 'no call id in payload']);

        // "incoming" → "inbound", "outgoing" → "outbound"
        $wDirN = preg_match('/^out/i', $wDir) ? 'outbound' : 'inbound';

        // SparkTG timestamps are IST wall-clock without timezone ("2026-11-20 14:36:29")
        $parseIst = function($v) {
            if (!$v) return date('Y-m-d H:i:s');
            $v = trim(str_replace('T', ' ', (string)$v));
            if (preg_match('/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?)/', $v, $m)) return $m[1];
            return date('Y-m-d H:i:s');
        };
        $wStartN = $parseIst($wStart);
        $wEndN   = $wEnd ? $parseIst($wEnd) : date('Y-m-d H:i:s');
        $wDurI   = (int)$wDur;

        $wTxnE   = e($db, $wTxnId);
        $wPhoneE = e($db, $wPhone);
        $wDispE  = e($db, $wDisp);
        $wRecE   = e($db, $wRec);
        $wAgentE = e($db, $wAgent);
        $wVirtE  = e($db, $wVirtual);

        // Add columns if not already present (once-per-call overhead is acceptable here)
        ensureCols($db, 'vmm_call_logs', [
            'recording_url'  => "VARCHAR(500) DEFAULT NULL",
            'source'         => "VARCHAR(20) DEFAULT 'widget'",
            'called_number'  => "VARCHAR(30) DEFAULT NULL",
        ]);

        // Upsert: dialer widget may have already created a 'pending' row for this call ID
        $wExist = row($db, "SELECT id FROM vmmdb.vmm_call_logs WHERE call_txn_id='$wTxnE' LIMIT 1");
        if ($wExist) {
            $wRecSql = $wRecE ? "recording_url='$wRecE'," : '';
            q($db, "UPDATE vmmdb.vmm_call_logs SET
                        status='enriched', disposition='$wDispE',
                        duration_seconds=$wDurI, ended_at='$wEndN',
                        {$wRecSql}source='webhook'
                    WHERE call_txn_id='$wTxnE'");
        } else {
            q($db, "INSERT INTO vmmdb.vmm_call_logs
                        (call_txn_id, direction, phone, agent_email, status,
                         disposition, duration_seconds, started_at, ended_at,
                         recording_url, source, called_number)
                    VALUES
                        ('$wTxnE','$wDirN','$wPhoneE','','enriched',
                         '$wDispE',$wDurI,'$wStartN','$wEndN',
                         '$wRecE','webhook','$wVirtE')");
        }

        ok(['received' => $wTxnId, 'direction' => $wDirN, 'disposition' => $wDisp]);

    // ── SparkTG Status — verify webhook is live (call from browser or Postman) ──
    case 'vmm-sparktg-status':
        $wsConfigured = defined('SPARKTG_ACCOUNT_ID') && constant('SPARKTG_ACCOUNT_ID');
        $wsTokenSet   = defined('SPARKTG_WEBHOOK_TOKEN');
        $wsRecent = tableExistsIn($db, 'vmmdb', 'vmm_call_logs')
            ? rows($db, "SELECT call_txn_id, direction, phone, disposition,
                                duration_seconds, started_at, ended_at, source
                         FROM vmmdb.vmm_call_logs
                         WHERE source='webhook'
                         ORDER BY started_at DESC LIMIT 10")
            : [];
        ok([
            'sparktgConfigured' => (bool)$wsConfigured,
            'webhookTokenSet'   => (bool)$wsTokenSet,
            'webhookUrl'        => 'https://crmvmm.openmindservices.in/webhook/vmm-sparktg-event?token=vmm2024',
            'recentWebhookCalls'=> $wsRecent,
        ]);

    case 'vmm-sp-vendors':
        $r = rows($db, "SELECT id, name FROM {$px}vendors WHERE is_deleted='No' AND status='1' ORDER BY name");
        ok(['vendors' => $r]);

    case 'vmm-sp-store':
        $code = e($db, $GET['code'] ?? '');
        if (!$code) fail('code required');
        $r = row($db, "SELECT s.id, s.code, s.name as storename, s.email as storeemail, s.address, s.city,
            s.regionname, s.statename, s.openingdate, s.managername, s.managermobileno,
            s.asmname, s.asmmobileno,
            fm.id as fmid, fm.name as fmname, fm.email as fmemail, fm.mobileno as fmmobileno, fm.city as fmcity
            FROM {$px}stores s
            LEFT JOIN {$px}facilitymanager fm ON fm.id = s.fmid AND fm.is_deleted='No'
            WHERE s.code = '$code' AND s.is_deleted='No' AND s.status='1' LIMIT 1");
        if (!$r) fail('Store not found', 404);
        ok(['store' => $r]);

    case 'vmm-sp-employee':
        $code   = e($db, $GET['code']   ?? '');
        $mobile = e($db, $GET['mobile'] ?? '');
        if ($code) {
            $r = row($db, "SELECT id, code, name, mobileno, email, alternative, designation FROM {$px}employees WHERE code='$code' AND is_deleted='No' AND status='1' LIMIT 1");
        } elseif ($mobile) {
            $r = row($db, "SELECT id, code, name, mobileno, email, alternative, designation FROM {$px}employees WHERE mobileno='$mobile' AND is_deleted='No' AND status='1' LIMIT 1");
        } else { fail('code or mobile required'); }
        if (!$r) fail('Employee not found', 404);
        ok(['employee' => $r]);

    case 'vmm-sp-amc-vendor':
        $store   = e($db, $GET['storeCode'] ?? '');
        $product = e($db, $GET['product']   ?? '');
        // Placeholder — extend if you have an AMC table
        ok(['vendor' => null]);

    case 'vmm-sp-escalation-matrix':
        $product  = e($db, $GET['product']  ?? '');
        $vendorId = e($db, $GET['vendorId'] ?? '');
        $where = "vp.is_deleted='No' AND vp.status='1'";
        if ($product)  $where .= " AND p.name='$product'";
        if ($vendorId) $where .= " AND vp.vendorid='$vendorId'";
        $r = rows($db, "SELECT vp.id, vp.code, p.name as productname, v.name as vendorname, vp.vendorid,
            el.escalationlevel, el.emailids, el.ccemailids, el.tat
            FROM {$px}vendorproducts vp
            JOIN {$px}products p ON p.id=vp.productId AND p.is_deleted='No'
            JOIN {$px}vendors v ON v.id=vp.vendorId AND v.is_deleted='No'
            LEFT JOIN {$px}levelofescalation el ON el.vendorproductid=vp.id AND el.is_deleted='No'
            WHERE $where ORDER BY el.escalationlevel");
        ok(['matrix' => $r]);

    // ── Generate complaint number ──────────────────────────────────────────────
    case 'vmm-generate-comp-no':
        q($db, "CALL generateReferenceNo(@lastid)");
        $r = row($db, "SELECT @lastid as cno");
        $no = date('ymd') . $r['cno'];
        ok(['complaintno' => $no]);

    // ── Log complaint ─────────────────────────────────────────────────────────
    case 'vmm-log-complaint':
        if ($METHOD !== 'POST') fail('POST required');
        $b = $body;

        $complaintno = '';
        // Generate complaint number — increment vmm_referenceno directly
        $refRow = row($db, "SELECT id, lastno FROM {$px}referenceno ORDER BY id DESC LIMIT 1");
        $newRefNo = ($refRow ? (int)$refRow['lastno'] : 0) + 1;
        if ($refRow) {
            q($db, "UPDATE {$px}referenceno SET lastno=$newRefNo WHERE id=" . (int)$refRow['id']);
        } else {
            q($db, "INSERT INTO {$px}referenceno (lastno) VALUES ($newRefNo)");
        }
        $base_no = date('ymd') . $newRefNo;
        $prefix_code = e($db, $b['prefixCode'] ?? '');
        $complaintno = $prefix_code ? $prefix_code . '-' . $base_no : $base_no;

        // Store snapshot
        $storerefid = (int)($b['storerefid'] ?? 0);
        if (!$storerefid) {
            $storeId = (int)($b['storeId'] ?? 0);
            $empId   = (int)($b['empId']   ?? 0);
            $emp   = row($db, "SELECT * FROM {$px}employees WHERE id=$empId AND is_deleted='No' LIMIT 1");
            $store = row($db, "SELECT s.*, fm.name as fmname, fm.email as fmemail, fm.mobileno as fmmobileno, fm.city as fmcity
                FROM {$px}stores s LEFT JOIN {$px}facilitymanager fm ON fm.id=s.fmid WHERE s.id=$storeId AND s.is_deleted='No' LIMIT 1");
            if (!$emp || !$store) fail('Employee or store not found');

            $ins_store = "INSERT INTO {$px}complaintstores
                (empid,empcode,empname,sourceofcomplaints,empmobileno,empemail,emptalternativeno,empdesignation,
                 storeid,storecode,storename,storeemail,storeaddress,storecity,storeregion,statename,openingdate,
                 managername,managermobileno,asmname,asmmobileno,fmid,fmname,fmemail,fmmobileno,fmcity,
                 sourceofctxnid,sourceofcsubject,sourceofcmobileno,uid,created,updated,is_deleted)
                VALUES (
                {$emp['id']},'" . e($db,$emp['code']) . "','" . e($db,$emp['name']) . "','" . e($db,$b['sourceOfComplaints']??'') . "',
                '" . e($db,$b['empContactNo']??$emp['mobileno']) . "','" . e($db,$b['empEmail']??$emp['email']) . "',
                '" . e($db,$emp['alternative']??'') . "','" . e($db,$emp['designation']??'') . "',
                {$store['id']},'" . e($db,$store['code']) . "','" . e($db,$store['name']) . "','" . e($db,$store['email']) . "',
                '" . e($db,$store['address']??'') . "','" . e($db,$store['city']??'') . "','" . e($db,$store['regionname']??'') . "',
                '" . e($db,$store['statename']??'') . "','" . e($db,$store['openingdate']??'') . "',
                '" . e($db,$store['managername']??'') . "','" . e($db,$store['managermobileno']??'') . "',
                '" . e($db,$store['asmname']??'') . "','" . e($db,$store['asmmobileno']??'') . "',
                " . (int)($store['fmid']??0) . ",'" . e($db,$store['fmname']??'') . "','" . e($db,$store['fmemail']??'') . "',
                '" . e($db,$store['fmmobileno']??'') . "','" . e($db,$store['fmcity']??'') . "',
                '" . e($db,$b['txnid']??'') . "','" . e($db,$b['subject']??'') . "','" . e($db,$b['mobileno']??'') . "',
                " . (int)($b['uid']??1) . ",NOW(),NOW(),'No')";
            q($db, $ins_store);
            $storerefid = mysqli_insert_id($db);
        }

        mysqli_begin_transaction($db);
        try {
            $tat_days = (int)($b['tat'] ?? 0);
            $edc_val  = $tat_days > 0 ? "'" . date('Y-m-d', strtotime("+$tat_days days")) . "'" : 'NULL';
            $ins_complaint = "INSERT INTO {$px}complaints
                (complaintno,storerefid,productid,productcode,productname,producttype,vendorname,vendorid,
                 productmodel,productlocation,typeofcomplaint,natureofproblem,tat,closuredate,uid,created,updated,is_deleted)
                VALUES (
                '$complaintno',$storerefid,
                " . (int)($b['productid']??0) . ",'" . e($db,$b['productCode']??'') . "','" . e($db,$b['productname']??'') . "',
                '" . e($db,$b['producttype']??'') . "','" . e($db,$b['vendorName']??'') . "'," . (int)($b['vendorId']??0) . ",
                '" . e($db,$b['productModel']??'') . "','" . e($db,$b['productLocation']??'') . "',
                '" . e($db,$b['typeOfComplaints']??'') . "','" . e($db,$b['natureOfProblem']??'') . "',
                " . (int)($b['tat']??0) . ",$edc_val," . (int)($b['uid']??1) . ",NOW(),NOW(),'No')";
            q($db, $ins_complaint);
            $complaintid = mysqli_insert_id($db);

            $ins_log = "INSERT INTO {$px}complaintlogs
                (complaintid,status,currentstatus,fupdonevia,subject,remarks,uid,created,updated,is_deleted)
                VALUES ($complaintid,'Logged',1,'','','" . e($db,$b['remarks']??'') . "'," . (int)($b['uid']??1) . ",NOW(),NOW(),'No')";
            q($db, $ins_log);

            mysqli_commit($db);
            ok(['complaintno' => $complaintno, 'complaintid' => $complaintid]);
        } catch (Exception $ex) {
            mysqli_rollback($db);
            fail($ex->getMessage(), 500);
        }

    // ── Get complaint ─────────────────────────────────────────────────────────
    case 'vmm-get-complaint':
        $no = e($db, $GET['complaintno'] ?? '');
        if (!$no) fail('complaintno required');
        $r = row($db, "SELECT c.*, s.storename, s.storecode, s.storeemail, s.fmname, s.fmemail, s.fmmobileno,
            s.empname, s.empmobileno, l.status, l.remarks, l.created as log_created
            FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
            WHERE c.is_deleted='No' AND c.complaintno='$no' LIMIT 1");
        if (!$r) fail('Complaint not found', 404);
        ok(['complaint' => $r]);

    // ── Update complaint ──────────────────────────────────────────────────────
    case 'vmm-update-complaint':
        if ($METHOD !== 'POST') fail('POST required');
        $b = $body;
        $complaintId = (int)($b['complaintId'] ?? 0);
        if (!$complaintId) fail('complaintId required');

        // Always use the actual last status from DB — a plain update must never change complaint status
        $lastRealLog = row($db, "SELECT status FROM {$px}complaintlogs WHERE complaintid=$complaintId AND is_deleted='No' AND status IN ('Logged','Open','Escalated','Closed','Resolved','Partially Closed') ORDER BY id DESC LIMIT 1");
        $status = $lastRealLog['status'] ?? 'Logged';
        $followupMethod = e($db, $b['followupMethod']   ?? 'Call');
        $txnId          = e($db, $b['txnId']            ?? '');
        $mobileCalled   = e($db, $b['mobileCalled']     ?? '');
        $emailSubject   = e($db, $b['emailSubject']     ?? '');
        $vendorTicketNo = e($db, $b['vendorTicketNo']   ?? '');
        $delayMain      = e($db, $b['delayMain']        ?? '');
        $delaySub       = e($db, $b['delaySub']         ?? '');
        $remarks        = e($db, $b['remarks']          ?? '');
        $newEdc         = e($db, $b['newClosureDate']   ?? '');
        $uid            = (int)($b['uid']               ?? 1);
        $escLevel       = (int)($b['escalationLevel']   ?? 1);

        $ins = "INSERT INTO {$px}complaintlogs
            (complaintid,status,currentstatus,fupdonevia,subject,mobileno,txnid,
             reasonfordelay,subreasonfordelay,remarks,uid,created,updated,is_deleted)
            VALUES ($complaintId,'$status',1,'$followupMethod','$emailSubject',
            '$mobileCalled','$txnId','$delayMain','$delaySub','$remarks',$uid,NOW(),NOW(),'No')";
        q($db, $ins);
        $logid = mysqli_insert_id($db);

        if ($vendorTicketNo) {
            q($db, "UPDATE {$px}vendorescalations SET ticketno='$vendorTicketNo' WHERE id=(SELECT MAX(id) FROM (SELECT id FROM {$px}vendorescalations WHERE complaintid=$complaintId) t)");
        }
        if ($newEdc) {
            q($db, "INSERT INTO {$px}vendorescalations (logid,complaintid,escalationlevel,ticketno,closuredate,uid,created,updated,is_deleted)
                VALUES ($logid,$complaintId,$escLevel,'$vendorTicketNo','$newEdc',$uid,NOW(),NOW(),'No')");
            q($db, "UPDATE {$px}complaints SET closuredate='$newEdc', updated=NOW() WHERE id=$complaintId");
        }
        q($db, "DELETE FROM {$px}followup_assignments WHERE complaint_id=$complaintId");
        ok(['complaintId' => $complaintId, 'status' => $status]);

    // ── Escalate complaint ────────────────────────────────────────────────────
    case 'vmm-escalate-complaint':
        if ($METHOD !== 'POST') fail('POST required');
        $b = $body;
        $complaintId    = (int)($b['complaintId']    ?? 0);
        if (!$complaintId) fail('complaintId required');
        $followupMethod = e($db, $b['followupMethod']  ?? 'Call');
        $txnId          = e($db, $b['txnId']           ?? '');
        $mobileCalled   = e($db, $b['mobileCalled']    ?? '');
        $emailSubject   = e($db, $b['emailSubject']    ?? '');
        $vendorTicketNo = e($db, $b['vendorTicketNo']  ?? '');
        $delayMain      = e($db, $b['delayMain']       ?? '');
        $delaySub       = e($db, $b['delaySub']        ?? '');
        $remarks        = e($db, $b['remarks']         ?? '');
        $newEdc         = e($db, $b['newClosureDate']  ?? '');
        $uid            = (int)($b['uid']              ?? 1);
        $escLevel       = (int)($b['escalationLevel']  ?? 1);

        $ins_log = "INSERT INTO {$px}complaintlogs
            (complaintid,status,currentstatus,fupdonevia,subject,mobileno,txnid,
             reasonfordelay,subreasonfordelay,remarks,uid,created,updated,is_deleted)
            VALUES ($complaintId,'Escalated',1,'$followupMethod','$emailSubject',
            '$mobileCalled','$txnId','$delayMain','$delaySub','$remarks',$uid,NOW(),NOW(),'No')";
        q($db, $ins_log);
        $logid = mysqli_insert_id($db);

        q($db, "INSERT INTO {$px}vendorescalations
            (logid,complaintid,escalationlevel,ticketno,closuredate,uid,uuid,created,updated,is_deleted)
            VALUES ($logid,$complaintId,$escLevel,'$vendorTicketNo','$newEdc',$uid,0,NOW(),NOW(),'No')");
        if ($newEdc) {
            q($db, "UPDATE {$px}complaints SET closuredate='$newEdc', updated=NOW() WHERE id=$complaintId");
        }
        q($db, "DELETE FROM {$px}followup_assignments WHERE complaint_id=$complaintId");

        ok(['complaintId' => $complaintId, 'status' => 'Escalated']);

    // ── Close complaint ───────────────────────────────────────────────────────
    case 'vmm-close-complaint':
        if ($METHOD !== 'POST') fail('POST required');
        $b = $body;
        $complaintId   = (int)($b['complaintId']  ?? 0);
        if (!$complaintId) fail('complaintId required');
        $closureStatus  = e($db, $b['closureStatus']  ?? 'Closed');
        $followupMethod = e($db, $b['followupMethod'] ?? 'Call');
        $txnId          = e($db, $b['txnId']          ?? '');
        $mobileCalled   = e($db, $b['mobileCalled']   ?? '');
        $emailSubject   = e($db, $b['emailSubject']   ?? '');
        $vendorTicketNo = e($db, $b['vendorTicketNo'] ?? '');
        $delayMain      = e($db, $b['delayMain']      ?? '');
        $delaySub       = e($db, $b['delaySub']       ?? '');
        $remarks        = e($db, $b['remarks']        ?? '');
        $closureDate    = e($db, $b['closureDate']    ?? '');
        $newEdc         = e($db, $b['newClosureDate'] ?? '');
        $closedBy       = e($db, $b['closedBy']       ?? '');
        $uid            = (int)($b['uid']             ?? 1);
        $escLevel       = (int)($b['escalationLevel'] ?? 1);
        $closureDateVal = $closureDate ? "'$closureDate'" : 'NULL';

        $ins_log = "INSERT INTO {$px}complaintlogs
            (complaintid,status,currentstatus,fupdonevia,subject,mobileno,txnid,
             reasonfordelay,subreasonfordelay,caseclosedby,closureinformdate,
             remarks,uid,created,updated,is_deleted)
            VALUES ($complaintId,'$closureStatus',1,'$followupMethod','$emailSubject',
            '$mobileCalled','$txnId','$delayMain','$delaySub','$closedBy',
            $closureDateVal,'$remarks',$uid,NOW(),NOW(),'No')";
        q($db, $ins_log);
        $logid = mysqli_insert_id($db);

        if ($newEdc) {
            $existingEsc = row($db, "SELECT id FROM {$px}vendorescalations WHERE complaintid=$complaintId AND is_deleted='No' ORDER BY id DESC LIMIT 1");
            if ($existingEsc) {
                q($db, "UPDATE {$px}vendorescalations SET closuredate='$newEdc', escalationlevel=$escLevel, logid=$logid, updated=NOW() WHERE id=" . (int)$existingEsc['id']);
            } else {
                q($db, "INSERT INTO {$px}vendorescalations (logid,complaintid,escalationlevel,ticketno,closuredate,uid,uuid,created,updated,is_deleted) VALUES ($logid,$complaintId,$escLevel,'$vendorTicketNo','$newEdc',$uid,0,NOW(),NOW(),'No')");
            }
            q($db, "UPDATE {$px}complaints SET closuredate='$newEdc', updated=NOW() WHERE id=$complaintId");
        }
        q($db, "DELETE FROM {$px}followup_assignments WHERE complaint_id=$complaintId");
        ok(['complaintId' => $complaintId, 'closureStatus' => $closureStatus]);

    // ── Not connected ─────────────────────────────────────────────────────────
    case 'vmm-not-connected':
        if ($METHOD !== 'POST') fail('POST required');
        $b             = $body;
        $complaintId   = (int)($b['complaintId']    ?? 0);
        $uid           = (int)($b['uid']            ?? 1);
        $remarks       = e($db, $b['remarks']       ?? 'Not Connected');
        $suppressEmail = !empty($b['suppressEmail']);
        $newEdc        = e($db, $b['newClosureDate'] ?? '');
        $hoEmail       = e($db, $b['hoEmail']        ?? '');
        $toOverride    = e($db, $b['toOverride']     ?? '');
        $ccEmails      = array_filter(array_map('trim', (array)($b['ccEmails'] ?? [])));
        $ncMobile      = e($db, $b['mobileCalled']   ?? '');
        $ncTxnId       = e($db, $b['txnId']          ?? '');
        $ncMethod      = e($db, $b['followupMethod'] ?? 'Call');
        if (!$complaintId) fail('complaintId required');

        // Use delay reason from form if provided, else carry forward from last log
        $formDelayMain = e($db, $b['delayMain'] ?? '');
        $formDelaySub  = e($db, $b['delaySub']  ?? '');
        if ($formDelayMain) {
            $delayMain = $formDelayMain;
            $delaySub  = $formDelaySub;
        } else {
            // Skip logs with no delay reason (e.g. Reopened by CRM bot) to carry forward the last real delay reason
            $prevLog   = row($db, "SELECT reasonfordelay, subreasonfordelay FROM {$px}complaintlogs WHERE complaintid=$complaintId AND is_deleted='No' AND reasonfordelay != '' ORDER BY id DESC LIMIT 1");
            $delayMain = e($db, $prevLog['reasonfordelay']    ?? '');
            $delaySub  = e($db, $prevLog['subreasonfordelay'] ?? '');
        }

        // Inherit the last real case status so the status column stays consistent
        $prevReal = row($db, "SELECT status FROM {$px}complaintlogs WHERE complaintid=$complaintId AND is_deleted='No' AND status IN ('Logged','Open','Escalated','Closed','Resolved','Partially Closed','Reopened') ORDER BY id DESC LIMIT 1");
        $ncStatus = $prevReal['status'] ?? 'Open';

        // Log NC action — fupdonevia = method used (Call), remarks = outcome
        q($db, "INSERT INTO {$px}complaintlogs
            (complaintid,status,currentstatus,fupdonevia,mobileno,txnid,reasonfordelay,subreasonfordelay,remarks,uid,created,updated,is_deleted)
            VALUES ($complaintId,'$ncStatus',1,'$ncMethod','$ncMobile','$ncTxnId','$delayMain','$delaySub','$remarks',$uid,NOW(),NOW(),'No')");
        $logid = mysqli_insert_id($db);

        // Update EDC if provided — also update logid so history JOIN links to this NC log
        if ($newEdc) {
            $esc = row($db, "SELECT id FROM {$px}vendorescalations WHERE complaintid=$complaintId AND is_deleted='No' ORDER BY id DESC LIMIT 1");
            if ($esc) {
                q($db, "UPDATE {$px}vendorescalations SET closuredate='$newEdc', logid=$logid, updated=NOW() WHERE id=" . (int)$esc['id']);
            } else {
                q($db, "INSERT INTO {$px}vendorescalations (logid,complaintid,escalationlevel,ticketno,closuredate,uid,uuid,created,updated,is_deleted) VALUES ($logid,$complaintId,1,'','$newEdc',$uid,0,NOW(),NOW(),'No')");
            }
            q($db, "UPDATE {$px}complaints SET closuredate='$newEdc', updated=NOW() WHERE id=$complaintId");
        }

        // Fetch store email, FM email and complaint details for the email
        $cdet = row($db, "SELECT c.complaintno, c.productname, s.storename, s.storecode, s.storeemail, s.fmemail
            FROM {$px}complaints c JOIN {$px}complaintstores s ON s.id=c.storerefid
            WHERE c.id=$complaintId LIMIT 1");

        $emailSent = false;
        if (!$suppressEmail && $cdet && !empty($cdet['storeemail'])) {
            // Get app-only token
            $ch = curl_init("https://login.microsoftonline.com/" . GRAPH_TENANT_ID . "/oauth2/v2.0/token");
            curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER=>true, CURLOPT_POST=>true,
                CURLOPT_POSTFIELDS=>http_build_query([
                    'grant_type'=>'client_credentials','client_id'=>GRAPH_CLIENT_ID,
                    'client_secret'=>GRAPH_CLIENT_SECRET,'scope'=>'https://graph.microsoft.com/.default',
                ])]);
            $tok = json_decode(curl_exec($ch), true)['access_token'] ?? null;
            curl_close($ch);

            if ($tok) {
                $toAddr = $toOverride ?: $cdet['storeemail'];
                $fmAddr = $cdet['fmemail'] ?? '';
                $subj   = "Follow-up: {$cdet['complaintno']} — {$cdet['productname']} ({$cdet['storename']})";
                $html   = "<p>Dear Store Manager,</p>"
                    . "<p>We attempted to follow up on complaint <strong>{$cdet['complaintno']}</strong> "
                    . "regarding <strong>{$cdet['productname']}</strong> at <strong>{$cdet['storename']} ({$cdet['storecode']})</strong>.</p>"
                    . "<p>We were unable to reach the store at this time. "
                    . "Kindly ensure the issue is attended to at the earliest and share the latest status with us.</p>"
                    . "<p>Regards,<br/>VMM Helpdesk</p>";
                $mkR = fn($e) => [['emailAddress'=>['address'=>trim($e)]]];
                $ccList = [];
                if ($fmAddr) $ccList[] = ['emailAddress'=>['address'=>trim($fmAddr)]];
                if ($hoEmail) $ccList[] = ['emailAddress'=>['address'=>trim($hoEmail)]];
                foreach ($ccEmails as $ccAddr) {
                    if ($ccAddr) $ccList[] = ['emailAddress'=>['address'=>$ccAddr]];
                }
                $payload = ['message'=>[
                    'subject'=>$subj,'body'=>['contentType'=>'HTML','content'=>$html],
                    'toRecipients'=>$mkR($toAddr),
                    'ccRecipients'=>$ccList,
                ],'saveToSentItems'=>true];
                $mailbox = urlencode(GRAPH_MAILBOX);
                $ch2 = curl_init("https://graph.microsoft.com/v1.0/users/$mailbox/sendMail");
                curl_setopt_array($ch2, [CURLOPT_RETURNTRANSFER=>true,CURLOPT_POST=>true,
                    CURLOPT_POSTFIELDS=>json_encode($payload),
                    CURLOPT_HTTPHEADER=>["Authorization: Bearer $tok","Content-Type: application/json"]]);
                curl_exec($ch2);
                $sendCode = curl_getinfo($ch2, CURLINFO_HTTP_CODE);
                curl_close($ch2);
                $emailSent = ($sendCode < 300);
                if ($emailSent) {
                    q($db, "UPDATE {$px}complaintlogs SET remarks=CONCAT(remarks, ' · Mail sent to store for complaint status update') WHERE id=$logid");
                }

                // Log email event to case history
                $allCcAddrs = array_filter(array_merge([$fmAddr, $hoEmail], $ccEmails));
                $ccLog = implode(', ', $allCcAddrs);
                $emailNote = e($db, $emailSent
                    ? "Not Connected email sent to $toAddr" . ($ccLog ? " (CC: $ccLog)" : '')
                    : "Not Connected email failed to send");
                q($db, "INSERT INTO {$px}complaintlogs
                    (complaintid,status,currentstatus,fupdonevia,remarks,uid,created,updated,is_deleted)
                    VALUES ($complaintId,'Not Connected',1,'Email Sent','$emailNote',$uid,NOW(),NOW(),'No')");
            }
        }

        q($db, "DELETE FROM {$px}followup_assignments WHERE complaint_id=$complaintId");
        ok(['success' => true, 'emailSent' => $emailSent]);

    // ── Update EDC ────────────────────────────────────────────────────────────
    case 'vmm-update-edc':
        if ($METHOD !== 'POST') fail('POST required');
        $b = $body;
        $complaintId = (int)($b['complaintId'] ?? 0);
        $newEdc      = e($db, $b['newClosureDate']  ?? '');
        $delayMain   = e($db, $b['delayMain']       ?? '');
        $delaySub    = e($db, $b['delaySub']        ?? '');
        $remarks     = e($db, $b['remarks']         ?? '');
        $uid         = (int)($b['uid']              ?? 1);
        if (!$complaintId || !$newEdc) fail('complaintId and newClosureDate required');

        // Update EDC on latest escalation record and directly on complaint
        $esc = row($db, "SELECT id FROM {$px}vendorescalations WHERE complaintid=$complaintId AND is_deleted='No' ORDER BY id DESC LIMIT 1");
        if ($esc) {
            q($db, "UPDATE {$px}vendorescalations SET closuredate='$newEdc' WHERE id=" . (int)$esc['id']);
        }
        q($db, "UPDATE {$px}complaints SET closuredate='$newEdc', updated=NOW() WHERE id=$complaintId");

        // Log the EDC update to complaint history
        q($db, "INSERT INTO {$px}complaintlogs
            (complaintid,status,currentstatus,fupdonevia,reasonfordelay,subreasonfordelay,remarks,uid,created,updated,is_deleted)
            VALUES ($complaintId,'Updated',1,'EDC Followup','$delayMain','$delaySub','EDC updated to $newEdc" . ($remarks ? " — $remarks" : "") . "',$uid,NOW(),NOW(),'No')");

        q($db, "DELETE FROM {$px}followup_assignments WHERE complaint_id=$complaintId");

        ok(['complaintId' => $complaintId, 'newEdc' => $newEdc]);

    // ── Send email via app-only Graph API (no user token needed) ─────────────
    case 'vmm-send-email':
        if ($METHOD !== 'POST') fail('POST required');
        $b       = $body;
        $to      = array_filter((array)($b['to']      ?? []));
        $cc      = array_filter((array)($b['cc']      ?? []));
        $subject = trim($b['subject'] ?? '');
        $html    = trim($b['html']    ?? '');
        if (!$subject || !$html || empty($to)) fail('to, subject and html required');

        // 1. Get app-only token
        $ch = curl_init("https://login.microsoftonline.com/" . GRAPH_TENANT_ID . "/oauth2/v2.0/token");
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => http_build_query([
                'grant_type'    => 'client_credentials',
                'client_id'     => GRAPH_CLIENT_ID,
                'client_secret' => GRAPH_CLIENT_SECRET,
                'scope'         => 'https://graph.microsoft.com/.default',
            ]),
        ]);
        $tokenData = json_decode(curl_exec($ch), true);
        curl_close($ch);
        $token = $tokenData['access_token'] ?? null;
        if (!$token) fail('Failed to obtain mail token');

        // 2. Send via Graph API
        $mkRecip = fn($emails) => array_values(array_map(fn($e) => ['emailAddress' => ['address' => trim($e)]], $emails));
        $payload = json_encode([
            'message' => [
                'subject'       => $subject,
                'body'          => ['contentType' => 'HTML', 'content' => $html],
                'toRecipients'  => $mkRecip($to),
                'ccRecipients'  => $mkRecip($cc),
            ],
            'saveToSentItems' => true,
        ]);
        $mailbox = urlencode(GRAPH_MAILBOX);
        $ch2 = curl_init("https://graph.microsoft.com/v1.0/users/$mailbox/sendMail");
        curl_setopt_array($ch2, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $payload,
            CURLOPT_HTTPHEADER     => ["Authorization: Bearer $token", "Content-Type: application/json"],
        ]);
        $sendBody = curl_exec($ch2);
        $sendCode = curl_getinfo($ch2, CURLINFO_HTTP_CODE);
        curl_close($ch2);
        if ($sendCode >= 300) {
            $err = json_decode($sendBody, true)['error']['message'] ?? "HTTP $sendCode";
            fail($err);
        }
        ok(['sent' => true]);

    // ── Follow-up complaints list ──────────────────────────────────────────────
    case 'vmm-followup-complaints':
        $r = rows($db, "SELECT c.id, c.complaintno, c.productname, c.vendorname, c.created,
            COALESCE(esc.closuredate, c.closuredate) as edc,
            s.storecode, s.storename, s.storeemail, s.storeaddress, s.storecity, s.fmname, s.fmemail, s.empname, s.empmobileno, s.emptalternativeno,
            s.managername, s.managermobileno, s.asmname, s.asmmobileno, s.fmmobileno as fm_mobile,
            l.status, l.remarks as last_remark, l.reasonfordelay as last_delay_main,
            l.subreasonfordelay as last_delay_sub, l.created as last_updated,
            esc.ticketno, esc.escalationlevel,
            DATEDIFF(CURDATE(), COALESCE(esc.closuredate, c.closuredate)) as days_overdue,
            COALESCE(nc_agg.nc_count, 0) as nc_count,
            fa.assigned_to as assigned_uid
            FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid AND s.is_deleted='No'
            JOIN (SELECT complaintid, MAX(id) AS max_id FROM {$px}complaintlogs WHERE is_deleted='No' GROUP BY complaintid) _lmax ON _lmax.complaintid=c.id
            JOIN {$px}complaintlogs l ON l.id=_lmax.max_id
            LEFT JOIN (SELECT complaintid, MAX(id) AS max_id FROM {$px}vendorescalations WHERE is_deleted='No' GROUP BY complaintid) _emax ON _emax.complaintid=c.id
            LEFT JOIN {$px}vendorescalations esc ON esc.id=_emax.max_id
            LEFT JOIN {$px}followup_assignments fa ON fa.complaint_id=c.id
            LEFT JOIN (SELECT complaintid, COUNT(*) as nc_count FROM {$px}complaintlogs WHERE fupdonevia='Not Connected' AND is_deleted='No' GROUP BY complaintid) nc_agg ON nc_agg.complaintid=c.id
            WHERE c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved') AND c.productname != 'Pest Control'
            AND COALESCE(esc.closuredate, c.closuredate) <= CURDATE()
            ORDER BY COALESCE(esc.closuredate, c.closuredate) ASC");
        ok(['complaints' => $r]);

    // ── Store-level pending followups (same store, all open) ──────────────────
    case 'vmm-store-followups':
        $sfCode = e($db, $GET['storecode'] ?? '');
        if (!$sfCode) fail('storecode required');
        $sfRows = rows($db, "SELECT c.id, c.complaintno, c.productname, c.vendorname,
            l.status as current_status,
            l.remarks as last_remark,
            l.reasonfordelay as last_delay_main,
            l.subreasonfordelay as last_delay_sub,
            COALESCE(esc.closuredate, c.closuredate) as edc,
            DATEDIFF(CURDATE(), COALESCE(esc.closuredate, c.closuredate)) as days_overdue,
            COALESCE(nc_agg.nc_count, 0) as nc_count
            FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid AND s.is_deleted='No'
            JOIN (SELECT complaintid, MAX(id) AS max_id FROM {$px}complaintlogs WHERE is_deleted='No' GROUP BY complaintid) _lmax ON _lmax.complaintid=c.id
            JOIN {$px}complaintlogs l ON l.id=_lmax.max_id
            LEFT JOIN (SELECT complaintid, MAX(id) AS max_id FROM {$px}vendorescalations WHERE is_deleted='No' GROUP BY complaintid) _emax ON _emax.complaintid=c.id
            LEFT JOIN {$px}vendorescalations esc ON esc.id=_emax.max_id
            LEFT JOIN (SELECT complaintid, COUNT(*) as nc_count FROM {$px}complaintlogs WHERE fupdonevia='Not Connected' AND is_deleted='No' GROUP BY complaintid) nc_agg ON nc_agg.complaintid=c.id
            WHERE s.storecode='$sfCode' AND c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved') AND c.productname != 'Pest Control'
            AND COALESCE(esc.closuredate, c.closuredate) <= CURDATE()
            ORDER BY COALESCE(esc.closuredate, c.closuredate) ASC");
        ok(['complaints' => $sfRows]);

    // ── Store employees (call queue) ──────────────────────────────────────────
    case 'vmm-store-employees':
        $seCode = e($db, $GET['storecode'] ?? '');
        if (!$seCode) fail('storecode required');
        $seRows = rows($db, "SELECT id, code, name, mobileno, alternative, designation, status
            FROM {$px}employees
            WHERE is_deleted='No' AND mobileno != '' AND mobileno != '0'
            AND LOWER(email) LIKE LOWER(CONCAT('$seCode.%'))
            ORDER BY
              CASE WHEN LOWER(designation) LIKE '%sm%' AND LOWER(designation) NOT LIKE '%asm%' THEN 0
                   WHEN LOWER(designation) LIKE '%asm%' THEN 1
                   ELSE 2 END, name");
        ok(['employees' => $seRows]);

    // ── Follow-up users list (for assignment dropdown) ────────────────────────
    case 'vmm-followup-users':
        $fuAll = rows($db, "SELECT * FROM {$px}users
            WHERE (is_deleted IS NULL OR is_deleted != 'Yes')
            AND (status IS NULL OR CAST(status AS CHAR) != '0')
            AND (email LIKE '%@openmind.in' OR email LIKE '%@openmindserviceslimited.in')
            AND email NOT IN ('inder@openmind.in','amandeep@openmind.in','intern@openmind.in')
            ORDER BY name");
        $fuUsers = array_values(array_filter(array_map(function($u) {
            $nm = trim($u['name'] ?? $u['username'] ?? '');
            if (!$nm) return null;
            return ['id' => $u['id'], 'name' => $nm, 'email' => $u['email'] ?? ''];
        }, $fuAll)));
        ok(['users' => $fuUsers]);

    // ── Assign follow-up complaints to users ──────────────────────────────────
    case 'vmm-assign-followup':
        if ($METHOD !== 'POST') fail('POST required');
        $asgns = $body['assignments'] ?? [];
        $asgBy = (int)($body['assigned_by'] ?? 0);
        // Store-level conflict check: prevent assigning a store already owned by a different agent
        $cmpToUid = [];
        foreach ($asgns as $a) {
            $cid = (int)($a['complaint_id'] ?? 0);
            $uid = (int)($a['user_id'] ?? 0);
            if ($cid && $uid) $cmpToUid[$cid] = $uid;
        }
        if (!empty($cmpToUid)) {
            $cmpIdStr = implode(',', array_keys($cmpToUid));
            $storeRefs = rows($db, "SELECT c.id as cid, c.storerefid, cs.storecode
                FROM {$px}complaints c
                JOIN {$px}complaintstores cs ON cs.id=c.storerefid
                WHERE c.id IN ($cmpIdStr)");
            $storeToTarget = [];
            $storeCodes = [];
            foreach ($storeRefs as $r) {
                $sid = (int)$r['storerefid'];
                $storeToTarget[$sid] = $cmpToUid[(int)$r['cid']];
                $storeCodes[$sid] = $r['storecode'];
            }
            if (!empty($storeToTarget)) {
                $storeRefIds = implode(',', array_keys($storeToTarget));
                $existing = rows($db, "SELECT DISTINCT c2.storerefid, fa.assigned_to, u.name as agent_name
                    FROM {$px}complaints c2
                    JOIN {$px}followup_assignments fa ON fa.complaint_id=c2.id
                    JOIN {$px}users u ON u.id=fa.assigned_to
                    JOIN (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn
                          FROM {$px}complaintlogs WHERE is_deleted='No') llog ON llog.complaintid=c2.id AND llog.rn=1
                    WHERE c2.storerefid IN ($storeRefIds)
                      AND c2.is_deleted='No' AND llog.status NOT IN ('Closed','Resolved')");
                $conflicts = [];
                foreach ($existing as $e) {
                    $sid = (int)$e['storerefid'];
                    if (isset($storeToTarget[$sid]) && (int)$e['assigned_to'] !== $storeToTarget[$sid]) {
                        $code = $storeCodes[$sid] ?? "Store#$sid";
                        $conflicts[] = "$code (assigned to {$e['agent_name']})";
                    }
                }
                if (!empty($conflicts)) fail('Store already assigned to another agent: ' . implode(', ', $conflicts));
            }
        }
        $aCount = 0;
        foreach ($asgns as $a) {
            $cid = (int)($a['complaint_id'] ?? 0);
            $uid = (int)($a['user_id'] ?? 0);
            if (!$cid || !$uid) continue;
            $db->query("INSERT INTO {$px}followup_assignments (complaint_id, assigned_to, assigned_by)
                VALUES ($cid, $uid, $asgBy)
                ON DUPLICATE KEY UPDATE assigned_to=$uid, assigned_by=$asgBy, assigned_at=NOW()");
            $aCount++;
        }
        ok(['assigned' => $aCount]);

    // ── Self-assign: agent picks up next 10 stores ────────────────────────────
    case 'vmm-self-assign':
        if ($METHOD !== 'POST') fail('POST required');
        $saUid = (int)($body['user_id'] ?? 0);
        if (!$saUid) fail('user_id required');

        // Block if agent still has active assigned cases that are actually due —
        // must match vmm-my-followups' EDC filter, or this blocks on complaints
        // the agent can't even see yet in "Assigned to Me".
        $existing = row($db, "SELECT COUNT(*) as n FROM {$px}followup_assignments fa
            JOIN {$px}complaints c ON c.id=fa.complaint_id
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
            LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}vendorescalations WHERE is_deleted='No') _e WHERE _e.rn=1) esc ON esc.complaintid=c.id
            WHERE fa.assigned_to=$saUid AND c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved')
            AND COALESCE(esc.closuredate, c.closuredate) <= CURDATE()");
        if (($existing['n'] ?? 0) > 0) fail('complete_existing');

        // Find oldest 10 stores with NO complaints assigned to any agent
        $saStores = rows($db, "SELECT c.storerefid
            FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid AND s.is_deleted='No'
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
            LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}vendorescalations WHERE is_deleted='No') _e WHERE _e.rn=1) esc ON esc.complaintid=c.id
            WHERE c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved') AND c.productname != 'Pest Control'
            AND COALESCE(esc.closuredate, c.closuredate) <= CURDATE()
            AND c.storerefid NOT IN (
                SELECT DISTINCT c2.storerefid FROM {$px}complaints c2
                JOIN {$px}followup_assignments fa2 ON fa2.complaint_id=c2.id
                JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l2 WHERE _l2.rn=1) l2 ON l2.complaintid=c2.id
                WHERE c2.is_deleted='No' AND l2.status NOT IN ('Closed','Resolved')
            )
            GROUP BY c.storerefid
            ORDER BY MIN(COALESCE(esc.closuredate, c.closuredate)) ASC
            LIMIT 10");

        if (empty($saStores)) { ok(['assigned' => 0, 'stores' => 0]); break; }

        // Serialise concurrent self-assign requests so two agents cannot grab the same stores
        row($db, "SELECT GET_LOCK('vmm_self_assign', 10) as l");

        $saStoreIds = implode(',', array_map(fn($s) => (int)$s['storerefid'], $saStores));

        // Get all complaint IDs from those stores that are STILL unassigned (re-check inside lock)
        $saCmps = rows($db, "SELECT c.id FROM {$px}complaints c
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
            LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}vendorescalations WHERE is_deleted='No') _e WHERE _e.rn=1) esc ON esc.complaintid=c.id
            LEFT JOIN {$px}followup_assignments fa ON fa.complaint_id=c.id
            WHERE c.storerefid IN ($saStoreIds) AND c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved') AND c.productname != 'Pest Control'
            AND COALESCE(esc.closuredate, c.closuredate) <= CURDATE()
            AND fa.complaint_id IS NULL");

        $saCount = 0;
        foreach ($saCmps as $saCmp) {
            $scid = (int)$saCmp['id'];
            // INSERT IGNORE: if another agent grabbed this complaint between the SELECT and now, skip it
            $db->query("INSERT IGNORE INTO {$px}followup_assignments (complaint_id, assigned_to, assigned_by)
                VALUES ($scid, $saUid, $saUid)");
            $saCount++;
        }

        row($db, "SELECT RELEASE_LOCK('vmm_self_assign') as l");
        ok(['assigned' => $saCount, 'stores' => count($saStores)]);

    // ── Queue email via SharePoint → Power Automate ───────────────────────────
    case 'vmm-queue-email':
        if ($METHOD !== 'POST') fail('POST required');
        $qNo   = trim($body['complaint_no'] ?? '');
        $qCC   = trim($body['cc_emails']    ?? '');
        $qBody = trim($body['email_body']   ?? '');
        $qType = trim($body['trigger_type'] ?? 'NC'); // NC | Connected | Escalation
        if (!$qNo) fail('complaint_no required');

        // Get Graph token (same app reg — needs Sites.ReadWrite.All granted)
        $qCh = curl_init("https://login.microsoftonline.com/" . GRAPH_TENANT_ID . "/oauth2/v2.0/token");
        curl_setopt_array($qCh, [CURLOPT_RETURNTRANSFER=>true, CURLOPT_POST=>true,
            CURLOPT_POSTFIELDS=>http_build_query([
                'grant_type'=>'client_credentials','client_id'=>GRAPH_CLIENT_ID,
                'client_secret'=>GRAPH_CLIENT_SECRET,'scope'=>'https://graph.microsoft.com/.default',
            ])]);
        $qTok = json_decode(curl_exec($qCh), true)['access_token'] ?? null;
        curl_close($qCh);
        if (!$qTok) fail('Could not authenticate');

        // Write row to SharePoint list
        $spEndpoint = 'https://graph.microsoft.com/v1.0/sites/openmindservices.sharepoint.com:/sites/VMMCRMSupport:/lists/Complaint%20Management/items';
        $spPayload  = json_encode(['fields' => [
            'Title'       => $qNo,
            'CCEmail'     => $qCC,
            'EmailBody'   => $qBody,
            'EscalatedAt' => date('c'),
            'TriggerType' => $qType,
        ]]);
        $spCh = curl_init($spEndpoint);
        curl_setopt_array($spCh, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $spPayload,
            CURLOPT_HTTPHEADER     => ['Authorization: Bearer '.$qTok, 'Content-Type: application/json'],
        ]);
        $spRes  = json_decode(curl_exec($spCh), true);
        $spCode = curl_getinfo($spCh, CURLINFO_HTTP_CODE);
        curl_close($spCh);
        if ($spCode < 200 || $spCode >= 300) fail('Failed to queue email');
        ok(['queued' => true, 'item_id' => $spRes['id'] ?? null]);

    // ── Unassign follow-up complaints ─────────────────────────────────────────
    case 'vmm-unassign-followup':
        if ($METHOD !== 'POST') fail('POST required');
        $uIds = array_filter(array_map('intval', (array)($body['complaint_ids'] ?? [])));
        if (empty($uIds)) fail('complaint_ids required');
        $uIdStr = implode(',', $uIds);
        $tExists2 = row($db, "SELECT COUNT(*) as n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='{$px}followup_assignments'");
        if ($tExists2['n'] ?? 0) {
            $db->query("DELETE FROM {$px}followup_assignments WHERE complaint_id IN ($uIdStr)");
        }
        ok(['unassigned' => count($uIds)]);

    // ── My assigned follow-ups ─────────────────────────────────────────────────
    case 'vmm-my-followups':
        $mfUid = (int)($GET['user_id'] ?? 0);
        if (!$mfUid) fail('user_id required');
        $tExists = row($db, "SELECT COUNT(*) as n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='{$px}followup_assignments'");
        if (!($tExists['n'] ?? 0)) { ok(['complaints' => []]); break; }
        $mfRows = rows($db, "SELECT c.id, c.complaintno, c.productname, c.vendorname, c.created,
            s.storecode, s.storename, s.storeemail, s.fmname, s.fmemail, s.empname, s.empmobileno, s.emptalternativeno,
            s.managername, s.managermobileno, s.asmname, s.asmmobileno, s.fmmobileno as fm_mobile,
            l.status, l.remarks as last_remark, l.reasonfordelay as last_delay_main,
            l.subreasonfordelay as last_delay_sub, l.created as last_updated,
            COALESCE(esc.closuredate, c.closuredate) as edc, esc.ticketno, esc.escalationlevel,
            DATEDIFF(CURDATE(), COALESCE(esc.closuredate, c.closuredate)) as days_overdue,
            COALESCE(nc_agg.nc_count, 0) as nc_count
            FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid AND s.is_deleted='No'
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
            LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}vendorescalations WHERE is_deleted='No') _e WHERE _e.rn=1) esc ON esc.complaintid=c.id
            JOIN {$px}followup_assignments fa ON fa.complaint_id=c.id AND fa.assigned_to=$mfUid
            LEFT JOIN (SELECT complaintid, COUNT(*) as nc_count FROM {$px}complaintlogs WHERE fupdonevia='Not Connected' AND is_deleted='No' GROUP BY complaintid) nc_agg ON nc_agg.complaintid=c.id
            WHERE c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved') AND c.productname != 'Pest Control'
            AND COALESCE(esc.closuredate, c.closuredate) <= CURDATE()
            ORDER BY COALESCE(esc.closuredate, c.closuredate) ASC");
        ok(['complaints' => $mfRows]);

    // ── Bulk Not Connected (all pending complaints at a store in one action) ───
    case 'vmm-bulk-not-connected':
        if ($METHOD !== 'POST') fail('POST required');
        $bnc    = $body;
        $bncIds = array_values(array_filter(array_map('intval', (array)($bnc['complaintIds'] ?? []))));
        if (!$bncIds) fail('complaintIds required');
        $bncRem    = e($db, $bnc['remarks']        ?? 'Call initiated however could not be connected. Hence, we have sent a followup email for status update');
        $bncUid    = (int)($bnc['uid']             ?? 1);
        $bncEdc    = e($db, $bnc['newClosureDate']  ?? date('Y-m-d', strtotime('+1 day')));
        $bncMobile = e($db, $bnc['mobileCalled']    ?? '');
        $bncTxnId  = e($db, $bnc['txnId']           ?? '');

        // Batch-fetch the last real case status and last delay reason for all complaints
        $bncIdStr = implode(',', $bncIds);
        $bncRsRows = rows($db, "SELECT l.complaintid, l.status FROM {$px}complaintlogs l WHERE l.id IN (SELECT MAX(l2.id) FROM {$px}complaintlogs l2 WHERE l2.complaintid IN ($bncIdStr) AND l2.is_deleted='No' AND l2.status IN ('Logged','Open','Escalated','Closed','Resolved','Partially Closed','Reopened') GROUP BY l2.complaintid)");
        $bncStatusMap = [];
        foreach ($bncRsRows as $rs) $bncStatusMap[(int)$rs['complaintid']] = $rs['status'];

        // Carry forward each complaint's own delay reason (batch fetch latest log per complaint)
        $bncDelayRows = rows($db, "SELECT l.complaintid, l.reasonfordelay, l.subreasonfordelay FROM {$px}complaintlogs l WHERE l.id = (SELECT MAX(l2.id) FROM {$px}complaintlogs l2 WHERE l2.complaintid = l.complaintid AND l2.is_deleted='No') AND l.complaintid IN ($bncIdStr)");
        $bncDelayMap = [];
        foreach ($bncDelayRows as $dr) $bncDelayMap[(int)$dr['complaintid']] = [$dr['reasonfordelay'], $dr['subreasonfordelay']];

        foreach ($bncIds as $bncId) {
            $bncStatus = $bncStatusMap[$bncId] ?? 'Open';
            [$bncMain, $bncSub] = $bncDelayMap[$bncId] ?? ['', ''];
            $bncMain = e($db, $bncMain); $bncSub = e($db, $bncSub);
            q($db, "INSERT INTO {$px}complaintlogs
                (complaintid,status,currentstatus,fupdonevia,mobileno,txnid,reasonfordelay,subreasonfordelay,remarks,uid,created,updated,is_deleted)
                VALUES ($bncId,'$bncStatus',1,'Call','$bncMobile','$bncTxnId','$bncMain','$bncSub','$bncRem',$bncUid,NOW(),NOW(),'No')");
            $bncLogId = mysqli_insert_id($db);
            q($db, "UPDATE {$px}vendorescalations SET closuredate='$bncEdc', logid=$bncLogId, updated=NOW() WHERE complaintid=$bncId AND is_deleted='No' ORDER BY id DESC LIMIT 1");
            q($db, "UPDATE {$px}complaints SET closuredate='$bncEdc', updated=NOW() WHERE id=$bncId");
            q($db, "DELETE FROM {$px}followup_assignments WHERE complaint_id=$bncId");
        }

        // Fetch store email from first complaint
        $bncFirst = $bncIds[0];
        $bncStore = row($db, "SELECT c.complaintno, s.storename, s.storecode, s.storeemail, s.fmemail
            FROM {$px}complaints c JOIN {$px}complaintstores s ON s.id=c.storerefid
            WHERE c.id=$bncFirst LIMIT 1");
        $bncEmailSent = false;

        if ($bncStore && !empty($bncStore['storeemail'])) {
            // Build complaint table rows for email
            $bncIdList = implode(',', $bncIds);
            $bncCRows = rows($db, "SELECT c.complaintno, c.productname,
                c.closuredate as edc, DATEDIFF(CURDATE(), c.closuredate) as days_overdue
                FROM {$px}complaints c
                WHERE c.id IN ($bncIdList) ORDER BY c.closuredate ASC");

            $bncTableRows = '';
            foreach ($bncCRows as $br) {
                $ov = (int)$br['days_overdue'];
                $ovText = $ov > 0 ? "$ov days overdue" : 'Due today';
                $ovColor = $ov > 0 ? '#dc2626' : '#374151';
                $edcFmt = $br['edc'] ? date('d M Y', strtotime($br['edc'])) : '—';
                $bncTableRows .= "<tr><td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;font-family:monospace'>" . htmlspecialchars($br['complaintno']) . "</td>"
                    . "<td style='padding:6px 10px;border-bottom:1px solid #e2e8f0'>" . htmlspecialchars($br['productname']) . "</td>"
                    . "<td style='padding:6px 10px;border-bottom:1px solid #e2e8f0'>$edcFmt</td>"
                    . "<td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;color:$ovColor'>$ovText</td></tr>";
            }

            $bncSN = htmlspecialchars($bncStore['storename']);
            $bncSC = htmlspecialchars($bncStore['storecode']);
            $bncCnt = count($bncIds);
            $bncHtml = "<p>Dear Store Manager,</p>"
                . "<p>We attempted to follow up with <strong>$bncSN ($bncSC)</strong> but were unable to connect at this time.</p>"
                . "<p>The following <strong>$bncCnt complaint(s)</strong> require your attention:</p>"
                . "<table style='border-collapse:collapse;width:100%;font-size:13px'>"
                . "<thead><tr style='background:#f1f5f9'>"
                . "<th style='padding:7px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em'>Complaint No</th>"
                . "<th style='padding:7px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em'>Product</th>"
                . "<th style='padding:7px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em'>EDC</th>"
                . "<th style='padding:7px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em'>Status</th>"
                . "</tr></thead><tbody>$bncTableRows</tbody></table>"
                . "<p style='margin-top:16px'>Kindly ensure these issues are attended to at the earliest and share the latest status with us.</p>"
                . "<p>Regards,<br/>VMM Helpdesk</p>";
            $bncSubj = "Follow-up Required: $bncCnt Open Complaint(s) at $bncSN ($bncSC)";

            // Get Graph token
            $bncCh = curl_init("https://login.microsoftonline.com/" . GRAPH_TENANT_ID . "/oauth2/v2.0/token");
            curl_setopt_array($bncCh, [CURLOPT_RETURNTRANSFER=>true, CURLOPT_POST=>true,
                CURLOPT_POSTFIELDS=>http_build_query(['grant_type'=>'client_credentials','client_id'=>GRAPH_CLIENT_ID,
                    'client_secret'=>GRAPH_CLIENT_SECRET,'scope'=>'https://graph.microsoft.com/.default'])]);
            $bncTok = json_decode(curl_exec($bncCh), true)['access_token'] ?? null;
            curl_close($bncCh);

            if ($bncTok) {
                $bncMkR = fn($e) => [['emailAddress'=>['address'=>trim($e)]]];
                $bncTo = $bncStore['storeemail'];
                $bncCC = $bncStore['fmemail'] ?? '';
                $bncPayload = ['message'=>['subject'=>$bncSubj,'body'=>['contentType'=>'HTML','content'=>$bncHtml],
                    'toRecipients'=>$bncMkR($bncTo),'ccRecipients'=>$bncCC ? $bncMkR($bncCC) : []],'saveToSentItems'=>true];
                $bncCh2 = curl_init("https://graph.microsoft.com/v1.0/users/" . urlencode(GRAPH_MAILBOX) . "/sendMail");
                curl_setopt_array($bncCh2, [CURLOPT_RETURNTRANSFER=>true,CURLOPT_POST=>true,
                    CURLOPT_POSTFIELDS=>json_encode($bncPayload),
                    CURLOPT_HTTPHEADER=>["Authorization: Bearer $bncTok","Content-Type: application/json"]]);
                curl_exec($bncCh2);
                $bncEmailSent = (curl_getinfo($bncCh2, CURLINFO_HTTP_CODE) < 300);
                curl_close($bncCh2);

                // Email sent — do NOT insert extra complaintlogs entries; latest log must remain the NC log
            }
        }
        ok(['success'=>true,'logged'=>count($bncIds),'emailSent'=>$bncEmailSent]);

    // ── Search complaints ─────────────────────────────────────────────────────
    case 'vmm-search-complaints':
        $q_text   = e($db, $GET['q']        ?? '');
        $from     = e($db, $GET['fromDate'] ?? $GET['from'] ?? '');
        $to       = e($db, $GET['toDate']   ?? $GET['to']   ?? '');
        $status   = e($db, $GET['status']   ?? '');
        $edcFrom  = e($db, $GET['edcFrom']  ?? '');
        $edcTo    = e($db, $GET['edcTo']    ?? '');
        $vendor   = e($db, $GET['vendor']   ?? '');
        $fm       = e($db, $GET['fm']       ?? '');
        $type     = e($db, $GET['type']     ?? '');
        $lim      = max(1, min(500, (int)($GET['limit']  ?? 50)));
        $off      = max(0, (int)($GET['offset'] ?? 0));
        $where = "c.is_deleted='No'";
        if ($q_text) $where .= " AND (c.complaintno LIKE '%$q_text%' OR s.storecode LIKE '%$q_text%' OR s.storename LIKE '%$q_text%' OR c.productname LIKE '%$q_text%' OR esc.ticketno LIKE '%$q_text%' OR s.fmname LIKE '%$q_text%')";
        if ($from)    $where .= " AND c.created >= '$from 00:00:00'";
        if ($to)      $where .= " AND c.created <= '$to 23:59:59'";
        if ($edcFrom) $where .= " AND c.closuredate >= '$edcFrom'";
        if ($edcTo)   $where .= " AND c.closuredate <= '$edcTo'";
        if ($vendor)  $where .= " AND c.vendorname LIKE '%$vendor%'";
        if ($fm)      $where .= " AND s.fmname LIKE '%$fm%'";
        if ($type)    $where .= " AND c.typeofcomplaint='$type'";
        $realStatuses = "'Logged','Open','Escalated','Closed','Resolved','Partially Closed'";
        if ($status === 'Pending')  $where .= " AND l.status NOT IN ('Closed','Resolved')";
        elseif ($status === 'Resolved') $where .= " AND l.status IN ('Closed','Resolved')";
        elseif ($status) $where .= " AND l.status='$status'";
        $baseQ = "FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid AND s.is_deleted='No'
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No' AND status IN ($realStatuses)) _l WHERE _l.rn=1) l ON l.complaintid=c.id
            LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}vendorescalations WHERE is_deleted='No') _e WHERE _e.rn=1) esc ON esc.complaintid=c.id
            WHERE $where";
        $cnt = row($db, "SELECT COUNT(*) as total $baseQ");
        $r = rows($db, "SELECT c.id, c.complaintno, c.productname, c.vendorname, c.typeofcomplaint, c.created,
            s.storecode, s.storename, s.fmname, s.fmmobileno, s.storecity as city, s.statename as state,
            l.status as current_status, l.remarks,
            c.closuredate as edc, esc.ticketno as vendor_ticketno,
            DATEDIFF(NOW(), c.created) as aging
            $baseQ ORDER BY c.id DESC LIMIT $lim OFFSET $off");
        ok(['complaints' => $r, 'total' => (int)($cnt['total'] ?? 0)]);

    // ── Complaint detail (full) ────────────────────────────────────────────────
    case 'vmm-complaint-detail':
        $no = e($db, $GET['no'] ?? '');
        if (!$no) fail('no required');
        $c = row($db, "SELECT c.*, s.storename, s.storecode, s.storeemail, s.fmname, s.fmemail, s.fmmobileno,
            s.empname, s.empmobileno, s.managername, s.managermobileno, s.storeaddress, s.storecity, s.fmcity,
            s.asmname, s.asmmobileno, s.statename
            FROM {$px}complaints c JOIN {$px}complaintstores s ON s.id=c.storerefid
            WHERE c.is_deleted='No' AND (c.complaintno='$no' OR c.id='$no') ORDER BY c.id DESC LIMIT 1");
        if (!$c) fail('Not found', 404);
        $logs = rows($db, "SELECT l.*, u.name as agentname, esc.ticketno, esc.escalationlevel, esc.closuredate
            FROM {$px}complaintlogs l
            LEFT JOIN {$px}users u ON u.id=l.uid AND u.is_deleted='No'
            LEFT JOIN {$px}vendorescalations esc ON esc.logid=l.id AND esc.is_deleted='No'
            WHERE l.is_deleted='No' AND l.complaintid=" . (int)$c['id'] . " ORDER BY l.id");
        ok(['complaint' => $c, 'logs' => $logs]);

    // ── Recent / open complaints for a store ──────────────────────────────────
    case 'vmm-recent-complaints':
        $code = e($db, $GET['storeCode'] ?? '');
        if (!$code) fail('storeCode required');
        $r = rows($db, "SELECT c.id, c.complaintno, c.productname, c.natureofproblem, c.vendorname, c.created, l.status
            FROM {$px}complaints c
            JOIN {$px}complaintstores s ON s.id=c.storerefid AND s.storecode='$code' AND s.is_deleted='No'
            JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
            WHERE c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved')
            ORDER BY c.id DESC");
        ok(['complaints' => $r]);

    // ── Dashboard stats ───────────────────────────────────────────────────────
    case 'vmm-dashboard-stats':
        $from = e($db, $GET['from'] ?? date('Y-m-01'));
        $to   = e($db, $GET['to']   ?? date('Y-m-d'));

        // Email prefixes that are non-agent accounts (system, admin, supervisors)
        $agentExclude = "AND u.email NOT REGEXP '^(appuser|inder|naveen|amandeep|deepansh|ajay|nezam|vmm\\\\.helpdesk|sandeep\\\\.yadav|mrutyunjaya\\\\.nayak|akhil\\\\.nair|intern)@'";

        // ── Summary stats ──
        $dsLogged    = row($db, "SELECT COUNT(*) as cnt FROM {$px}complaints c WHERE c.is_deleted='No' AND DATE(c.created) BETWEEN '$from' AND '$to'");
        $dsClosed    = row($db, "SELECT COUNT(*) as cnt FROM {$px}complaintlogs l WHERE l.is_deleted='No' AND l.status IN ('Closed','Resolved','Partially Closed') AND DATE(l.created) BETWEEN '$from' AND '$to' AND l.id = (SELECT MAX(id) FROM {$px}complaintlogs WHERE complaintid=l.complaintid AND is_deleted='No')");
        $dsEscalated = row($db, "SELECT COUNT(*) as cnt FROM {$px}complaintlogs l WHERE l.is_deleted='No' AND l.status='Escalated' AND DATE(l.created) BETWEEN '$from' AND '$to'");
        $dsEdcs      = row($db, "SELECT COUNT(*) as cnt FROM {$px}complaints c JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id WHERE c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved','Partially Closed') AND c.closuredate IS NOT NULL AND c.closuredate < CURDATE()");

        // ── Call stats (IB / OB handled = answered calls) ──
        $clRow = row($db, "SELECT
            SUM(direction='inbound'  AND disposition LIKE '%answer%') AS ib,
            SUM(direction='outbound' AND disposition LIKE '%answer%') AS ob
            FROM vmmdb.vmm_call_logs
            WHERE DATE(started_at) BETWEEN '$from' AND '$to'");

        // ── Agent productivity (all metrics in selected period, real agents only) ──
        $pLogged    = rows($db, "SELECT u.name as agent_name, u.id as uid, COUNT(*) as cnt FROM {$px}complaints c JOIN {$px}users u ON u.id=c.uid WHERE c.is_deleted='No' AND u.is_deleted='No' $agentExclude AND DATE(c.created) BETWEEN '$from' AND '$to' GROUP BY u.id,u.name");
        $pOpen      = rows($db, "SELECT u.name as agent_name, u.id as uid, COUNT(*) as cnt FROM {$px}complaints c JOIN {$px}users u ON u.id=c.uid JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id WHERE c.is_deleted='No' AND u.is_deleted='No' $agentExclude AND l.status NOT IN ('Closed','Resolved','Partially Closed') AND DATE(c.created) BETWEEN '$from' AND '$to' GROUP BY u.id,u.name");
        $pEscalated = rows($db, "SELECT u.name as agent_name, u.id as uid, COUNT(*) as cnt FROM {$px}complaintlogs l JOIN {$px}users u ON u.id=l.uid WHERE l.is_deleted='No' $agentExclude AND l.status='Escalated' AND DATE(l.created) BETWEEN '$from' AND '$to' GROUP BY u.id,u.name");
        $pClosed    = rows($db, "SELECT u.name as agent_name, u.id as uid, COUNT(*) as cnt FROM {$px}complaintlogs l JOIN {$px}users u ON u.id=l.uid WHERE l.is_deleted='No' $agentExclude AND l.status IN ('Closed','Resolved','Partially Closed') AND DATE(l.created) BETWEEN '$from' AND '$to' GROUP BY u.id,u.name");
        $pEdc       = rows($db, "SELECT u.name as agent_name, u.id as uid, COUNT(*) as cnt FROM {$px}complaintlogs l JOIN {$px}users u ON u.id=l.uid WHERE l.is_deleted='No' $agentExclude AND l.fupdonevia='EDC Followup' AND DATE(l.created) BETWEEN '$from' AND '$to' GROUP BY u.id,u.name");

        $mL=[]; foreach($pLogged    as $r) $mL[$r['uid']]=['n'=>$r['agent_name'],'v'=>(int)$r['cnt']];
        $mO=[]; foreach($pOpen      as $r) $mO[$r['uid']]=(int)$r['cnt'];
        $mE=[]; foreach($pEscalated as $r) $mE[$r['uid']]=(int)$r['cnt'];
        $mC=[]; foreach($pClosed    as $r) $mC[$r['uid']]=(int)$r['cnt'];
        $mD=[]; foreach($pEdc       as $r) $mD[$r['uid']]=(int)$r['cnt'];

        $uids=array_unique(array_merge(array_keys($mL),array_keys($mE),array_keys($mC),array_keys($mD)));
        $names=[]; foreach($pLogged as $r) $names[$r['uid']]=$r['agent_name']; foreach($pEscalated as $r) $names[$r['uid']]=$r['agent_name']; foreach($pClosed as $r) $names[$r['uid']]=$r['agent_name']; foreach($pEdc as $r) $names[$r['uid']]=$r['agent_name'];

        $prod=[];
        foreach($uids as $uid){
            $prod[]=['agent_name'=>$names[$uid]??('Agent #'.$uid),'logged'=>$mL[$uid]['v']??0,'escalated'=>$mE[$uid]??0,'closed'=>$mC[$uid]??0,'update_edc'=>$mD[$uid]??0,'open'=>$mO[$uid]??0];
        }
        usort($prod,function($a,$b){ return ($b['logged']+$b['escalated']+$b['closed'])-($a['logged']+$a['escalated']+$a['closed']); });

        ok([
            'stats'       => ['totalLogged'=>(int)$dsLogged['cnt'],'escalated'=>(int)$dsEscalated['cnt'],'closed'=>(int)$dsClosed['cnt'],'edcsPending'=>(int)$dsEdcs['cnt'],'ibCalls'=>(int)($clRow['ib']??0),'obCalls'=>(int)($clRow['ob']??0)],
            'productivity'=> $prod,
        ]);

    // ── User role ─────────────────────────────────────────────────────────────
    case 'vmm-user-role':
        $email = e($db, $GET['email'] ?? '');
        if (!$email) fail('email required');
        $u = row($db, "SELECT * FROM {$px}users WHERE email='$email' LIMIT 1");
        if (!$u) fail('User not found', 404);
        if (($u['is_deleted'] ?? 'No') === 'Yes') fail('User not found', 404);
        if (isset($u['status']) && (string)$u['status'] === '0') fail('User not found', 404);
        $urole = $u['role'] ?? $u['user_type'] ?? $u['type'] ?? 'agent';
        ok(['found' => true, 'user' => ['id' => $u['id'], 'name' => $u['name'] ?? $u['username'] ?? $email, 'email' => $u['email'] ?? $email, 'role' => $urole, 'type' => $urole], 'role' => $urole]);

    // ── SparkTG inbound ───────────────────────────────────────────────────────
    case 'vmm-sparktg-inbound':
        $mobile = e($db, $GET['mobile'] ?? '');
        if (!$mobile) fail('mobile required');
        $emp = row($db, "SELECT id, code, name, mobileno, email, designation FROM {$px}employees WHERE mobileno='$mobile' AND is_deleted='No' AND status='1' LIMIT 1");
        $ibStore = null; $ibOpen = []; $ibHist = [];
        if ($emp) {
            $ibStore = row($db, "SELECT s.id, s.code AS storeCode, s.name AS storeName,
                s.managername AS smName, s.managermobileno AS managerName
                FROM {$px}stores s
                JOIN {$px}complaintstores cs ON cs.storeid=s.id AND cs.empid={$emp['id']}
                WHERE s.is_deleted='No' ORDER BY cs.id DESC LIMIT 1");
            if ($ibStore) {
                $ibSC = e($db, $ibStore['storeCode']);
                $ibOpen = rows($db, "SELECT c.id, c.complaintno, c.productname, l.status as currentStatus
                    FROM {$px}complaints c
                    JOIN {$px}complaintstores s ON s.id=c.storerefid
                    JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
                    WHERE s.storecode='$ibSC' AND c.is_deleted='No' AND l.status NOT IN ('Closed','Resolved')
                    ORDER BY c.id DESC LIMIT 15");
                $ibHist = rows($db, "SELECT c.id, c.complaintno, c.productname, l.status as currentStatus, l.created as closedAt
                    FROM {$px}complaints c
                    JOIN {$px}complaintstores s ON s.id=c.storerefid
                    JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _l WHERE _l.rn=1) l ON l.complaintid=c.id
                    WHERE s.storecode='$ibSC' AND c.is_deleted='No' AND l.status IN ('Closed')
                    AND c.created >= DATE_SUB(NOW(), INTERVAL 90 DAY)
                    ORDER BY c.id DESC LIMIT 10");
            }
        }
        ok(['found' => !!$emp, 'employee' => $emp, 'store' => $ibStore,
            'openCount' => count($ibOpen), 'complaints' => $ibOpen, 'historical' => $ibHist]);

    // ── List all employees ────────────────────────────────────────────────────
    case 'vmm-employees-list':
        $elRows = rows($db, "SELECT id, code, name, mobileno, email, designation, status
            FROM {$px}employees WHERE is_deleted='No' ORDER BY name");
        ok(['employees' => $elRows]);

    // ── Update employee ────────────────────────────────────────────────────────
    case 'vmm-update-employee':
        if ($METHOD !== 'POST') fail('POST required');
        $ub   = json_decode(file_get_contents('php://input'), true) ?? [];
        $uId  = (int)($ub['id'] ?? 0);
        if (!$uId) fail('id required');
        $uName  = e($db, trim($ub['name']        ?? ''));
        $uMob   = e($db, trim($ub['mobile']       ?? ''));
        $uDesig = e($db, trim($ub['designation']  ?? ''));
        $uStat  = in_array($ub['status'] ?? '', ['1','0']) ? (int)$ub['status'] : 1;
        if (!$uName) fail('name required');
        q($db, "UPDATE {$px}employees SET name='$uName', mobileno='$uMob', designation='$uDesig', status=$uStat WHERE id=$uId AND is_deleted='No'");
        ok(['updated' => true]);

    // ── Add new employee (from inbound call registration) ─────────────────────
    case 'vmm-add-employee':
        $b        = json_decode(file_get_contents('php://input'), true) ?? [];
        $aeName   = e($db, trim($b['name']        ?? ''));
        $aeCode   = e($db, strtoupper(trim($b['code']      ?? '')));
        $aeMobile = e($db, trim($b['mobile']      ?? ''));
        $aeSCode  = e($db, strtoupper(trim($b['storeCode'] ?? '')));
        $aeDesig  = e($db, trim($b['designation'] ?? ''));
        if (!$aeName || !$aeCode || !$aeMobile || !$aeSCode) fail('name, code, mobile and storeCode required');
        // Reject if mobile already registered
        $aeMobChk = row($db, "SELECT id, name, code FROM {$px}employees WHERE mobileno='$aeMobile' AND is_deleted='No' LIMIT 1");
        if ($aeMobChk) fail("Mobile already registered to {$aeMobChk['name']} ({$aeMobChk['code']})");
        // Reject if employee code already in use
        $aeCodeChk = row($db, "SELECT id FROM {$px}employees WHERE code='$aeCode' AND is_deleted='No' LIMIT 1");
        if ($aeCodeChk) fail('Employee code already in use');
        // Verify store exists
        $aeStore = row($db, "SELECT id, name FROM {$px}stores WHERE code='$aeSCode' AND is_deleted='No' AND status='1' LIMIT 1");
        if (!$aeStore) fail('Store not found');
        $aeEmail = strtolower("$aeSCode.$aeCode@openmind.in");
        q($db, "INSERT INTO {$px}employees (code, name, mobileno, email, designation, status, is_deleted)
            VALUES ('$aeCode', '$aeName', '$aeMobile', '$aeEmail', '$aeDesig', '1', 'No')");
        $aeId = mysqli_insert_id($db);
        if (!$aeId) fail('Could not register employee');
        ok([
            'employee' => ['id' => $aeId, 'code' => $aeCode, 'name' => $aeName, 'mobileno' => $aeMobile, 'designation' => $aeDesig],
            'store'    => ['storeCode' => $aeSCode, 'storeName' => $aeStore['name']],
        ]);

    // ── Client data feed (Vishal Wholesale) ──────────────────────────────────
    case 'vmm-complaints-feed':
        // Auth — pass header: X-API-Key: <value from dbconfig.php VISHAL_API_KEY>
        $apiKey = $_SERVER['HTTP_X_API_KEY'] ?? $GET['key'] ?? '';
        if ($apiKey !== VISHAL_API_KEY) {
            http_response_code(401);
            echo json_encode(['success'=>false,'error'=>'Unauthorized']);
            exit;
        }

        // Date param — defaults to yesterday
        $feedDate = e($db, $GET['date'] ?? date('Y-m-d', strtotime('-1 day')));

        $rows = rows($db, "
            SELECT
                c.complaintno                                            AS 'Complaint No',
                DATE_FORMAT(c.created, '%d-%m-%Y %H:%i:%s')             AS 'Complaint Date',
                cs.empcode                                               AS 'Employee Code',
                cs.empname                                               AS 'Employee Name',
                cs.empmobileno                                           AS 'Employee Mobile No',
                cs.empdesignation                                        AS 'Employee Designation',
                cs.storecode                                             AS 'Store Code',
                cs.storename                                             AS 'Store Name',
                cs.storeregion                                           AS 'Store Region',
                c.productname                                            AS 'Product Name',
                c.producttype                                            AS 'Product Type',
                c.vendorname                                             AS 'Product Vendor',
                cs.fmname                                                AS 'FM Name',
                c.natureofproblem                                        AS 'Nature of Problem',
                first_log.remarks                                        AS 'First Remarks',
                last_log.remarks                                         AS 'Last Remarks',
                c.tat                                                    AS 'TAT',
                GREATEST(0, DATEDIFF(NOW(), c.created) - c.tat)         AS 'Over Due TAT',
                IFNULL(delay_log.reasonfordelay, '')                     AS 'Last Delay Reason',
                IFNULL(delay_log.subreasonfordelay, '')                  AS 'Last Sub Reason for Delay',
                IFNULL(delay_log.reasonfordelay, '')                     AS 'Reason for Delay',
                last_log.status                                          AS 'Current Status',
                CASE
                    WHEN c.closuredate IS NULL AND feed_esc.closuredate IS NULL THEN ''
                    ELSE DATE_FORMAT(GREATEST(IFNULL(c.closuredate,'1970-01-01'), IFNULL(feed_esc.closuredate,'1970-01-01')), '%d-%m-%Y')
                END                                                      AS 'EDC',
                DATE_FORMAT(last_log.created, '%d-%m-%Y %H:%i:%s')      AS 'Last Updated Datetime'
            FROM {$px}complaints c
            JOIN {$px}complaintstores cs ON cs.id = c.storerefid AND cs.is_deleted = 'No'
            JOIN (
                SELECT l1.complaintid, l1.remarks, l1.status, l1.created
                FROM {$px}complaintlogs l1
                WHERE l1.is_deleted = 'No'
                  AND l1.id = (SELECT MAX(l2.id) FROM {$px}complaintlogs l2 WHERE l2.complaintid = l1.complaintid AND l2.is_deleted = 'No')
            ) last_log ON last_log.complaintid = c.id
            JOIN (
                SELECT l1.complaintid, l1.remarks
                FROM {$px}complaintlogs l1
                WHERE l1.is_deleted = 'No'
                  AND l1.id = (SELECT MIN(l2.id) FROM {$px}complaintlogs l2 WHERE l2.complaintid = l1.complaintid AND l2.is_deleted = 'No')
            ) first_log ON first_log.complaintid = c.id
            LEFT JOIN (
                SELECT l1.complaintid, l1.reasonfordelay, l1.subreasonfordelay
                FROM {$px}complaintlogs l1
                WHERE l1.is_deleted = 'No' AND l1.reasonfordelay != ''
                  AND l1.id = (SELECT MAX(l2.id) FROM {$px}complaintlogs l2 WHERE l2.complaintid = l1.complaintid AND l2.is_deleted = 'No' AND l2.reasonfordelay != '')
            ) delay_log ON delay_log.complaintid = c.id
            LEFT JOIN (
                SELECT e1.complaintid, e1.closuredate
                FROM {$px}vendorescalations e1
                WHERE e1.is_deleted = 'No'
                  AND e1.id = (SELECT MAX(e2.id) FROM {$px}vendorescalations e2 WHERE e2.complaintid = e1.complaintid AND e2.is_deleted = 'No')
            ) feed_esc ON feed_esc.complaintid = c.id
            WHERE c.is_deleted = 'No'
              AND (
                DATE(c.created) = '$feedDate'
                OR c.id IN (SELECT complaintid FROM {$px}complaintlogs WHERE is_deleted='No' AND DATE(created) = '$feedDate')
              )
            ORDER BY c.created ASC
        ");

        $fmt = $GET['format'] ?? 'json';
        if ($fmt === 'csv') {
            header('Content-Type: text/csv; charset=utf-8');
            header('Content-Disposition: attachment; filename="vmm-complaints-' . $feedDate . '.csv"');
            if (!empty($rows)) {
                echo implode(',', array_map(fn($k) => '"' . $k . '"', array_keys($rows[0]))) . "\n";
                foreach ($rows as $row_) {
                    echo implode(',', array_map(fn($v) => '"' . str_replace('"', '""', $v ?? '') . '"', $row_)) . "\n";
                }
            }
            exit;
        }

        ok(['date' => $feedDate, 'count' => count($rows), 'complaints' => $rows]);

    // ── Agent Status Log — log a SparkTG status_change_complete event ────────
    case 'vmm-agent-status-log':
        if ($METHOD !== 'POST') fail('POST required');

        // Auto-create table on first use
        q($db, "CREATE TABLE IF NOT EXISTS vmm_agent_status_log (
            id          INT AUTO_INCREMENT PRIMARY KEY,
            agent_email VARCHAR(255) NOT NULL,
            status      INT          NOT NULL,
            break_id    INT          DEFAULT NULL,
            break_name  VARCHAR(100) DEFAULT NULL,
            started_at  DATETIME     NOT NULL,
            ended_at    DATETIME     DEFAULT NULL,
            INDEX idx_email_today (agent_email, started_at),
            INDEX idx_today (started_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

        $asEmail   = e($db, $body['email']     ?? '');
        $asStatus  = (int)($body['status']     ?? -1);
        $asBreakId = isset($body['breakId'])   ? (int)$body['breakId'] : null;
        $asBreakNm = e($db, $body['breakName'] ?? '');
        $asStarted = e($db, $body['startedAt'] ?? date('Y-m-d H:i:s'));

        if (!$asEmail) fail('email required');
        if ($asStatus < 0) fail('status required');

        // Serialize per-agent writes — SparkTG can fire status_change_complete twice
        // for a single click, causing duplicate open rows that inflate durations
        $lockName = 'vmm_asl_' . md5($asEmail);
        q($db, "SELECT GET_LOCK('$lockName', 5)");

        // Close any open row for this agent
        q($db, "UPDATE vmm_agent_status_log
                SET ended_at = '$asStarted'
                WHERE agent_email = '$asEmail' AND ended_at IS NULL");

        // Insert new open row
        $asBreakIdSql = $asBreakId !== null ? (int)$asBreakId : 'NULL';
        q($db, "INSERT INTO vmm_agent_status_log (agent_email, status, break_id, break_name, started_at)
                VALUES ('$asEmail', $asStatus, $asBreakIdSql, '$asBreakNm', '$asStarted')");

        q($db, "SELECT RELEASE_LOCK('$lockName')");

        ok(['logged' => true, 'status' => $asStatus]);

    // ── Agent Status Report — today's aggregated stats per agent ─────────────
    case 'vmm-agent-status-report':

        // Auto-create table on first use
        q($db, "CREATE TABLE IF NOT EXISTS vmm_agent_status_log (
            id          INT AUTO_INCREMENT PRIMARY KEY,
            agent_email VARCHAR(255) NOT NULL,
            status      INT          NOT NULL,
            break_id    INT          DEFAULT NULL,
            break_name  VARCHAR(100) DEFAULT NULL,
            started_at  DATETIME     NOT NULL,
            ended_at    DATETIME     DEFAULT NULL,
            INDEX idx_email_today (agent_email, started_at),
            INDEX idx_today (started_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

        $today = date('Y-m-d');

        // Agents: active Open Mind staff only
        $arAgents = rows($db, "SELECT id, name, email FROM {$px}users
            WHERE (is_deleted IS NULL OR is_deleted != 'Yes')
              AND (status IS NULL OR CAST(status AS CHAR) != '0')
              AND (email LIKE '%@openmind.in' OR email LIKE '%@openmindserviceslimited.in')
            ORDER BY name");

        if (!$arAgents) { ok(['agents' => []]); }

        $emails = array_map(fn($u) => "'" . e($db, $u['email']) . "'", $arAgents);
        $emailList = implode(',', $emails);

        // Today's aggregated seconds per break type, first login, last logout
        $arStats = rows($db, "SELECT
            agent_email,
            MIN(CASE WHEN status != 7 THEN started_at END)                  AS first_login_at,
            MAX(CASE WHEN status = 7 THEN started_at END)                   AS last_logout_at,
            SUM(CASE WHEN status = 0
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS available_s,
            SUM(CASE WHEN status = 3
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS short_break_s,
            SUM(CASE WHEN status = 1
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS meal_s,
            SUM(CASE WHEN status = 18
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS discussion_s,
            SUM(CASE WHEN status = 7
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS offline_s,
            SUM(CASE WHEN break_name LIKE '%New Joinee%' OR break_name LIKE '%NJ Training%'
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS training_nj_s,
            SUM(CASE WHEN break_name LIKE '%Process Training%'
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS training_pr_s,
            SUM(CASE WHEN break_name LIKE '%Soft Skill%'
                THEN TIMESTAMPDIFF(SECOND, started_at, IFNULL(ended_at, NOW())) ELSE 0 END) AS softskill_s
            FROM vmm_agent_status_log
            WHERE agent_email IN ($emailList)
              AND DATE(started_at) = '$today'
            GROUP BY agent_email");

        // Index stats by email
        $statsMap = [];
        foreach ($arStats as $st) $statsMap[$st['agent_email']] = $st;

        // Current open status per agent
        $arOpen = rows($db, "SELECT agent_email, status, break_id, break_name, started_at
            FROM vmm_agent_status_log
            WHERE agent_email IN ($emailList) AND ended_at IS NULL
            ORDER BY started_at DESC");
        $openMap = [];
        foreach ($arOpen as $op) {
            if (!isset($openMap[$op['agent_email']])) $openMap[$op['agent_email']] = $op;
        }

        // Talk time today from call logs
        $arTalk = rows($db, "SELECT agent_email,
            SUM(CASE WHEN disposition LIKE '%answer%' THEN duration_seconds ELSE 0 END) AS talk_s
            FROM vmm_call_logs
            WHERE agent_email IN ($emailList)
              AND DATE(started_at) = '$today'
            GROUP BY agent_email");
        $talkMap = [];
        foreach ($arTalk as $t) $talkMap[$t['agent_email']] = (int)($t['talk_s'] ?? 0);

        // Assemble result
        $arResult = [];
        foreach ($arAgents as $u) {
            $em  = $u['email'];
            $st  = $statsMap[$em] ?? [];
            $cur = $openMap[$em]  ?? null;
            $arResult[] = [
                'userId'       => $u['id'],
                'agentName'    => $u['name'],
                'agentEmail'   => $em,
                'firstLoginAt' => $st['first_login_at'] ?? null,
                'lastLogoutAt' => $st['last_logout_at'] ?? null,
                'availableS'   => (int)($st['available_s']   ?? 0),
                'talkS'        => $talkMap[$em] ?? 0,
                'shortBreakS'  => (int)($st['short_break_s'] ?? 0),
                'mealS'        => (int)($st['meal_s']        ?? 0),
                'discussionS'  => (int)($st['discussion_s']  ?? 0),
                'offlineS'     => (int)($st['offline_s']     ?? 0),
                'trainingNjS'  => (int)($st['training_nj_s'] ?? 0),
                'trainingPrS'  => (int)($st['training_pr_s'] ?? 0),
                'softskillS'   => (int)($st['softskill_s']   ?? 0),
                'currentStatus'   => $cur ? (int)$cur['status']   : null,
                'currentBreakId'  => $cur ? $cur['break_id']      : null,
                'currentBreakNm'  => $cur ? $cur['break_name']    : null,
                'currentSince'    => $cur ? $cur['started_at']    : null,
            ];
        }

        ok(['agents' => $arResult, 'asOf' => date('Y-m-d H:i:s')]);

    // ── Agent Fix Status — admin reconcile all agents from SparkTG live API ──
    case 'vmm-agent-fix-status':
        if ($METHOD !== 'POST') fail('POST required');

        if (!defined('SPARKTG_SVC_ID') || !defined('SPARKTG_ADMIN_USER') || !defined('SPARKTG_ADMIN_PASS')) {
            fail('SparkTG admin credentials not configured.', 501);
        }

        $svcId   = constant('SPARKTG_SVC_ID');
        $stUser  = constant('SPARKTG_ADMIN_USER');
        $stPass  = constant('SPARKTG_ADMIN_PASS');
        $apiUrl  = "https://telephonycloud.co.in/api/v1/agents?svc_id=" . urlencode($svcId);

        $ch = curl_init($apiUrl);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_TIMEOUT, 10);
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, true);
        curl_setopt($ch, CURLOPT_HTTPAUTH, CURLAUTH_BASIC);
        curl_setopt($ch, CURLOPT_USERPWD, "$stUser:$stPass");
        $resp     = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if (!$resp || $httpCode !== 200) fail('Could not reach SparkTG live API', 502);

        $liveAgents = json_decode($resp, true);
        if (!is_array($liveAgents)) fail('Unexpected response from SparkTG');

        $now   = date('Y-m-d H:i:s');
        $fixed = 0;

        foreach ($liveAgents as $la) {
            if (!($la['active'] ?? false)) continue;

            $laName = trim($la['name'] ?? '');
            if (!$laName || strtolower($laName) === 'admin') continue;

            // SparkTG: status=0 → Available; status=2 → on break (break_id = which break)
            $laStRaw   = (int)($la['status']   ?? 7);
            $laBreakId = (int)($la['break_id'] ?? 0);
            $ourStatus = ($laStRaw === 0) ? 0 : $laBreakId;
            $ourBidSql = $laBreakId > 0 ? $laBreakId : 'NULL';

            // Real start time from SparkTG (epoch-ms → UTC datetime, matches PHP date() timezone)
            $laTimeMs  = isset($la['time']) ? (int)$la['time'] : 0;
            $realStart = $laTimeMs > 0 ? date('Y-m-d H:i:s', intval($laTimeMs / 1000)) : $now;

            // Find CRM user by name
            $nmE  = e($db, $laName);
            $user = row($db, "SELECT email FROM vmmdb.vmm_users
                               WHERE name = '$nmE' AND is_deleted='no' AND status='1'
                               LIMIT 1");
            if (!$user) continue;

            $email = e($db, $user['email']);

            // Get current open row for this agent
            $cur = row($db, "SELECT status, break_id, started_at
                              FROM vmmdb.vmm_agent_status_log
                              WHERE agent_email='$email' AND ended_at IS NULL
                              ORDER BY started_at DESC LIMIT 1");

            if ($cur) {
                $curStatus  = (int)$cur['status'];
                $curBreakId = $cur['break_id'] !== null ? (int)$cur['break_id'] : 0;
                $statusSame = ($curStatus === $ourStatus && $curBreakId === $laBreakId);

                if ($statusSame) {
                    // Same status — only extend backward if SparkTG's real time is earlier
                    if ($laTimeMs > 0 && $realStart < $cur['started_at']) {
                        $rsE = e($db, $realStart);
                        q($db, "UPDATE vmmdb.vmm_agent_status_log SET started_at='$rsE'
                                WHERE agent_email='$email' AND ended_at IS NULL");
                        $fixed++;
                    }
                    // Otherwise nothing changed — leave the row alone
                } else {
                    // Status changed — close old row, open new one with real start time
                    q($db, "UPDATE vmmdb.vmm_agent_status_log SET ended_at='$now'
                            WHERE agent_email='$email' AND ended_at IS NULL");
                    $rsE = e($db, $realStart);
                    q($db, "INSERT INTO vmmdb.vmm_agent_status_log
                            (agent_email, status, break_id, break_name, started_at)
                            VALUES ('$email', $ourStatus, $ourBidSql, '', '$rsE')");
                    $fixed++;
                }
            } else {
                // No open row — insert with real start time
                $rsE = e($db, $realStart);
                q($db, "INSERT INTO vmmdb.vmm_agent_status_log
                        (agent_email, status, break_id, break_name, started_at)
                        VALUES ('$email', $ourStatus, $ourBidSql, '', '$rsE')");
                $fixed++;
            }
        }

        ok(['fixed' => $fixed, 'agentsChecked' => count($liveAgents)]);

    // ── AI polish (passthrough to n8n) ────────────────────────────────────────
    case 'vmm-ai-polish':
        // Keep this in n8n (OpenAI dependency) — return as-is
        $text = $body['text'] ?? '';
        ok(['polished' => $text]);

    // ── Complaint audit (third-party read-only) ───────────────────────────────
    case 'vmm-complaint-audit':
        // API key check — set AUDIT_KEY in dbconfig.php to restrict access
        if (defined('AUDIT_KEY') && constant('AUDIT_KEY') !== '') {
            $reqKey = $GET['key'] ?? $body['key'] ?? '';
            if ($reqKey !== constant('AUDIT_KEY')) {
                http_response_code(401);
                echo json_encode(['success' => false, 'error' => 'Unauthorized']);
                exit;
            }
        }

        $auNo  = e($db, $GET['no']     ?? $body['no']     ?? '');
        $auMob = e($db, $GET['mobile'] ?? $body['mobile'] ?? '');
        if (!$auNo && !$auMob) fail('Provide no (complaint number) or mobile (contact number)');

        // Find complaint IDs
        if ($auNo) {
            $auCmps = rows($db, "SELECT c.id FROM {$px}complaints c WHERE c.is_deleted='No' AND (c.complaintno='$auNo') LIMIT 1");
        } else {
            // Search by any mobile found in logs for this contact
            $auCmps = rows($db, "SELECT DISTINCT l.complaintid as id FROM {$px}complaintlogs l
                JOIN {$px}complaints c ON c.id=l.complaintid AND c.is_deleted='No'
                WHERE l.is_deleted='No' AND l.mobileno='$auMob' ORDER BY l.complaintid DESC LIMIT 50");
        }

        if (empty($auCmps)) fail('No complaints found', 404);

        $auResult = [];
        foreach ($auCmps as $auRow) {
            $cid = (int)$auRow['id'];

            // Complaint header
            $auC = row($db, "SELECT
                c.id, c.complaintno, c.created as logged_at,
                c.productname as product, c.natureproblem as nature, c.complainttype as type,
                c.vendorname as vendor, c.location,
                c.closuredate as original_edc,
                COALESCE(esc_cur.closuredate, c.closuredate) as current_edc,
                s.storecode, s.storename, s.storeemail as store_email,
                s.fmname as fm_name, s.fmmobileno as fm_mobile, s.fmemail as fm_email, s.fmcity as fm_city,
                s.empname as sm_name, s.empmobileno as sm_mobile,
                s.managername as asm_name, s.managermobileno as asm_mobile,
                s.asmname as rm_name, s.asmmobileno as rm_mobile,
                s.storeaddress as store_address, s.storecity as store_city, s.statename as state,
                l_cur.status as current_status
                FROM {$px}complaints c
                JOIN {$px}complaintstores s ON s.id=c.storerefid
                LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}vendorescalations WHERE is_deleted='No') _ecur WHERE _ecur.rn=1) esc_cur ON esc_cur.complaintid=c.id
                LEFT JOIN (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY complaintid ORDER BY id DESC) rn FROM {$px}complaintlogs WHERE is_deleted='No') _lcur WHERE _lcur.rn=1) l_cur ON l_cur.complaintid=c.id
                WHERE c.id=$cid LIMIT 1");

            if (!$auC) continue;

            // All log entries
            $auLogs = rows($db, "SELECT
                l.created as timestamp, l.status, l.fupdonevia as followup_via,
                l.subject, l.mobileno as mobile_called, l.txnid as txn_id,
                l.reasonfordelay as delay_reason, l.subreasonfordelay as delay_sub_reason,
                l.caseclosedby as closed_by_name, l.closureinformdate as closure_inform_date,
                l.remarks, u.name as updated_by
                FROM {$px}complaintlogs l
                LEFT JOIN {$px}users u ON u.id=l.uid
                WHERE l.is_deleted='No' AND l.complaintid=$cid
                ORDER BY l.id ASC");

            // All escalations
            $auEscs = rows($db, "SELECT
                e.created as timestamp, e.escalationlevel as level,
                e.ticketno as ticket_no, e.closuredate as edc_set,
                u.name as updated_by
                FROM {$px}vendorescalations e
                LEFT JOIN {$px}users u ON u.id=e.uid
                WHERE e.is_deleted='No' AND e.complaintid=$cid
                ORDER BY e.id ASC");

            $auResult[] = [
                'complaint'   => $auC,
                'logs'        => $auLogs,
                'escalations' => $auEscs,
            ];
        }

        ok(['count' => count($auResult), 'complaints' => $auResult]);

    default:
        fail("Unknown action: $action", 404);
    }

} catch (Exception $ex) {
    fail($ex->getMessage(), 500);
}
