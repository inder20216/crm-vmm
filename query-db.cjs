const mysql = require('mysql2/promise');
(async () => {
  try {
    const c = await mysql.createConnection({ host: 'localhost', user: 'root', database: 'vmmdb' });
    
    // Total rows
    const [rows] = await c.query('SELECT COUNT(*) AS total FROM vmm_call_logs');
    console.log('=== vmm_call_logs table ===');
    console.log('Total rows:', rows[0].total);
    
    // By source
    const [src] = await c.query("SELECT source, COUNT(*) AS cnt FROM vmm_call_logs GROUP BY source");
    console.log('By source:', JSON.stringify(src));
    
    // By disposition
    const [disp] = await c.query("SELECT disposition, COUNT(*) AS cnt FROM vmm_call_logs GROUP BY disposition");
    console.log('By disposition:', JSON.stringify(disp));
    
    // Yesterday ranges - need to figure out dates
    // Let's just get all the data
    
    // Check the stats calculation: missed = disposition NOT LIKE '%answer%' OR disposition='' OR disposition IS NULL
    const [missed] = await c.query(`SELECT 
      SUM(CASE WHEN disposition NOT LIKE '%answer%' OR disposition='' OR disposition IS NULL THEN 1 ELSE 0 END) AS missed_calc,
      SUM(CASE WHEN disposition LIKE '%answer%' THEN 1 ELSE 0 END) AS answered_calc,
      COUNT(*) AS total
      FROM vmm_call_logs`);
    console.log('Stats calculation:');
    console.log('  Total:', missed[0].total);
    console.log('  Missed (calc):', missed[0].missed_calc);
    console.log('  Answered (calc):', missed[0].answered_calc);
    
    // Per-day breakdown
    const [day] = await c.query("SELECT DATE(started_at) AS day, disposition, COUNT(*) AS cnt FROM vmm_call_logs GROUP BY DATE(started_at), disposition ORDER BY day");
    console.log('By day and disposition:', JSON.stringify(day));
    
    await c.end();
  } catch (err) {
    console.error('DB error:', err);
  }
})();
