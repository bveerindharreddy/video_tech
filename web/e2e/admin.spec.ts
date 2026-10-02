import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Pool } = require('../../node_modules/pg');
const { hashPassword } = require('../../src/passwords');
const email = `operator-${Date.now()}@example.test`;
const password = 'Internal acceptance 987!';
test.beforeAll(async () => {
 const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/vivent_browser_test' });
 try { await pool.query('INSERT INTO administrators(name,email,password_hash) VALUES($1,$2,$3)', ['Internal operator',email,await hashPassword(password)]); } finally { await pool.end(); }
});
test('super admin creates, suspends, restores and deletes internal accounts', async ({ page }) => {
 await page.goto('/admin');
 await page.getByLabel('Admin email').fill(email); await page.getByLabel('Password',{exact:true}).fill(password);
 await page.getByRole('button',{name:'Sign in as administrator'}).click();
 await expect(page.getByRole('heading',{name:'Organization overview'})).toBeVisible();
 const hostEmail=`internal-${Date.now()}@example.test`;
 await page.getByLabel('Name',{exact:true}).fill('Internal camera host');
 await page.getByLabel('Email',{exact:true}).fill(hostEmail);
 await page.getByLabel('Initial password').fill(password);
 await page.getByRole('button',{name:'Create account',exact:true}).click();
 const row=page.getByRole('row').filter({hasText:hostEmail}); await expect(row).toContainText('Active');
 page.on('dialog',dialog=>dialog.accept());
 await row.getByRole('button',{name:'Suspend',exact:true}).click(); await expect(row).toContainText('Suspended');
 await row.getByRole('button',{name:'Restore',exact:true}).click(); await expect(row).toContainText('Active');
 await page.screenshot({path:'test-results/admin-desktop.png',fullPage:true});
 await row.getByRole('button',{name:'Delete account',exact:true}).click(); await expect(row).toContainText('Deleted');
 await page.getByRole('button',{name:'Events',exact:true}).click(); await expect(page.getByRole('columnheader',{name:'Owner',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Devices',exact:true}).click(); await expect(page.getByRole('columnheader',{name:'Connection',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Audit log',exact:true}).click(); await expect(page.getByRole('cell',{name:'delete_account',exact:false}).first()).toBeVisible();
 await page.reload(); await expect(page.getByRole('heading',{name:'Organization overview'})).toBeVisible();
 await page.setViewportSize({width:390,height:844}); await page.screenshot({path:'test-results/admin-mobile.png',fullPage:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.getByRole('button',{name:'Sign out',exact:true}).click(); await expect(page.getByRole('heading',{name:'Super admin sign in'})).toBeVisible();
});
