import { Routes } from '@angular/router';
import { RectangleDetectionComponent } from './pages/rectangle-detection/rectangle-detection.component';

export const routes: Routes = [
  { path: '', redirectTo: 'rectangle-detection', pathMatch: 'full' },
  { path: 'rectangle-detection', component: RectangleDetectionComponent },
];
