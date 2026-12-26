/** An Angular app: golden snapshot, angular.test.ts and the viewer's angular test. */
export const ANGULAR_FILES: Record<string, string> = {
  "package.json": `{ "name": "ng", "dependencies": { "@angular/core": "20", "@angular/router": "20", "@angular/common": "20" } }`,
  "src/main.ts": `import { bootstrapApplication } from "@angular/platform-browser";\nimport { provideRouter } from "@angular/router";\nimport { AppComponent } from "./app/app.component";\nimport { routes } from "./app/app.routes";\nbootstrapApplication(AppComponent, { providers: [provideRouter(routes)] });\n`,
  "src/app/app.component.ts": `import { Component } from "@angular/core";
import { RouterLink, RouterOutlet } from "@angular/router";
import { HeaderComponent } from "./header.component";
@Component({
  selector: "app-root",
  imports: [RouterOutlet, RouterLink, HeaderComponent],
  template: \`
    <app-header title="Shop"><a routerLink="/items">Items</a></app-header>
    <router-outlet />
  \`,
})
export class AppComponent {}
`,
  "src/app/header.component.ts": `import { Component, Input } from "@angular/core";\n@Component({ selector: "app-header", template: \`<header><h1>{{ title }}</h1><ng-content></ng-content></header>\` })\nexport class HeaderComponent { @Input({ required: true }) title!: string; }\n`,
  "src/app/paths.ts": `export enum Path { Items = "items" }\n`,
  "src/app/app.routes.ts": `import type { Routes } from "@angular/router";
import { signedIn } from "./auth";
import { HomeComponent } from "./home.component";
import { Path } from "./paths";
export const routes: Routes = [
  { path: "", component: HomeComponent, pathMatch: "full" },
  { path: Path.Items, loadChildren: () => import("./items/items.routes").then((m) => m.ITEM_ROUTES), canActivate: [signedIn] },
  { path: "admin", loadChildren: () => import("./admin/admin.module").then((m) => m.AdminModule) },
  { path: "old", redirectTo: "items" },
];
`,
  "src/app/auth.ts": `import { inject } from "@angular/core";\nimport { ItemsService } from "./items/items.service";\nexport const signedIn = () => inject(ItemsService).ready();\n`,
  "src/app/home.component.ts": `import { Component } from "@angular/core";\n@Component({ selector: "app-home", template: "<p>Home</p>" })\nexport class HomeComponent {}\n`,
  "src/app/items/items.routes.ts": `import type { Routes } from "@angular/router";
export const ITEM_ROUTES: Routes = [
  { path: "", loadComponent: () => import("./items.component").then((m) => m.ItemsComponent) },
  { path: ":id", loadComponent: () => import("./item.component") },
];
`,
  "src/app/items/items.service.ts": `import { HttpClient } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
@Injectable({ providedIn: "root" })
export class ItemsService {
  private http = inject(HttpClient);
  ready() { return true; }
  list() { return this.http.get("/api/items"); }
  remove(id: number) { return this.http.delete(\`/api/items/\${id}\`); }
  label(id: number) { return "#" + id; }
}
`,
  "src/app/items/items.component.ts": `import { Component, output, input } from "@angular/core";
import { Router } from "@angular/router";
import { ItemRowComponent } from "./item-row.component";
import { ItemsService } from "./items.service";
import { AllowedDirective } from "./allowed.directive";
import { MoneyPipe } from "./money.pipe";
@Component({
  selector: "app-items",
  templateUrl: "./items.component.html",
  styleUrls: ["./items.component.css"],
  imports: [ItemRowComponent, AllowedDirective, MoneyPipe],
})
export class ItemsComponent {
  filter = input<string>("");
  picked = output<number>();
  items: { id: number; price: number }[] = [];
  constructor(private service: ItemsService, private router: Router) {}
  ngOnInit() { this.load(); }
  load() { this.service.list().subscribe((x) => (this.items = x as never)); }
  remove(id: number) { this.service.remove(id).subscribe(() => this.router.navigate(["/items", id])); }
}
`,
  "src/app/items/items.component.html": `<!-- the list -->
<h2 (click)="service.ready()">{{ service.label(1) }}</h2>
@if (items.length; as n) {
  @for (item of items; track item.id) {
    <app-item-row [item]="item" [class.big]="n > 3" (removed)="remove(item.id)" [routerLink]="['/items', item.id]"></app-item-row>
  } @empty {
    <p>Nothing yet</p>
  }
} @else {
  <button *appAllowed="'edit'; else none" appItemRowAction>Add {{ total | money: 'EUR' }}</button>
  <ng-template #none><i></i></ng-template>
}
`,
  "src/app/items/items.component.css": `h2 { color: red; }\n`,
  "src/app/items/item-row.component.ts": `import { Component, EventEmitter, Input, Output } from "@angular/core";\n@Component({ selector: "app-item-row, [appItemRow]", template: '<li *ngIf="item"><span *ngFor="let t of item.tags; let i = index">{{ t }}{{ i }}</span></li>' })\nexport class ItemRowComponent { @Input() item?: { tags: string[] }; @Output() removed = new EventEmitter<void>(); }\n`,
  "src/app/items/allowed.directive.ts": `import { Directive } from "@angular/core";\n@Directive({ selector: "[appAllowed]" })\nexport class AllowedDirective {}\n`,
  "src/app/items/money.pipe.ts": `import { Pipe } from "@angular/core";\n@Pipe({ name: "money" })\nexport class MoneyPipe { transform(v: number, c: string) { return v + c; } }\n`,
  "src/app/items/item.component.ts": `import { Component } from "@angular/core";\n@Component({ template: "<p>One</p>" })\nexport default class ItemComponent {}\n`,
  "src/app/admin/admin.module.ts": `import { NgModule } from "@angular/core";\nimport { AdminRoutingModule } from "./admin-routing.module";\nimport { AdminComponent } from "./admin.component";\n@NgModule({ declarations: [AdminComponent], imports: [AdminRoutingModule] })\nexport class AdminModule {}\n`,
  "src/app/admin/admin-routing.module.ts": `import { NgModule } from "@angular/core";\nimport { RouterModule } from "@angular/router";\nimport { AdminComponent } from "./admin.component";\n@NgModule({ imports: [RouterModule.forChild([{ path: "", component: AdminComponent }])], exports: [RouterModule] })\nexport class AdminRoutingModule {}\n`,
  "src/app/admin/admin.component.ts": `import { Component } from "@angular/core";\n@Component({ selector: "app-admin", template: "<p>Admin</p>", standalone: false })\nexport class AdminComponent {}\n`,
};
