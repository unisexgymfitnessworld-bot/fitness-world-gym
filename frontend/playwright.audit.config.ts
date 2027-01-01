import base from './playwright.config';
import { defineConfig, devices } from '@playwright/test';
export default defineConfig({...base,projects:[{name:'mobile',use:{...devices['Pixel 7']}}]});
