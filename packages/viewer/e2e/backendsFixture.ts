/** A small shop in two repositories: its pages, and the server that answers them. */
export const WEB: Record<string, string> = {
  "package.json": `{ "name": "shop-web", "dependencies": { "react": "19.0.0", "react-router-dom": "7.0.0" } }`,
  "src/api.ts": `const API_URL = import.meta.env.VITE_API;\n\nexport async function get(path: string) {\n  const res = await fetch(\`\${API_URL}\${path}\`);\n  return res.json();\n}\n`,
  "src/Article.tsx": `import { useEffect, useState } from "react";\nimport { useParams } from "react-router-dom";\nimport { get } from "./api";\nimport { similar } from "./search";\n\nexport function Article() {\n  const { slug, id } = useParams();\n  const [article, setArticle] = useState<{ title: string }>();\n  useEffect(() => {\n    get(\`/articles/\${slug}\`).then(setArticle);\n    get(\`/orders/\${id}\`);\n    similar(String(slug));\n  }, [slug, id]);\n  return <h1>{article?.title}</h1>;\n}\n`,
  "src/search.ts": `const SEARCH = import.meta.env.VITE_SEARCH;\n\nexport const similar = (slug: string) => fetch(\`\${SEARCH}/similar/\${slug}\`).then((r) => r.json());\n`,
  "src/router.tsx": `import { createBrowserRouter } from "react-router-dom";\nimport { Article } from "./Article";\n\nexport const router = createBrowserRouter([{ path: "/article/:slug", element: <Article /> }]);\n`,
};
export const API: Record<string, string> = {
  "package.json": `{ "name": "shop-api", "dependencies": { "express": "5.0.0", "@prisma/client": "6.0.0" } }`,
  "prisma/schema.prisma": `model Article {\n  id    Int    @id\n  slug  String @unique\n  title String\n  body  String\n}\n`,
  "src/db.js": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`,
  "src/articles.js": `import { prisma } from "./db.js";\nimport { priceOf } from "./billing.js";\n\nexport function findArticle(slug) {\n  return prisma.article.findUnique({ where: { slug }, select: { title: true, body: true } });\n}\n\nexport async function getArticle(req, res) {\n  res.json({ ...(await findArticle(req.params.slug)), price: await priceOf(req.params.slug) });\n}\n`,
  "src/billing.js": `const BILLING = process.env.BILLING_URL;\n\nexport async function priceOf(slug) {\n  const res = await fetch(\`\${BILLING}/prices/\${slug}\`);\n  return res.json();\n}\n`,
  "src/server.js": `import express from "express";\nimport { getArticle } from "./articles.js";\n\nconst app = express();\napp.get("/articles/:slug", getArticle);\napp.get("/v1/orders/:id", (req, res) => res.json({}));\napp.get("/v2/orders/:id", (req, res) => res.json({}));\napp.listen(3000);\n`,
};
/** What the server asks in turn; it asks the server back. */
export const BILLING: Record<string, string> = {
  "package.json": `{ "name": "billing-api", "dependencies": { "fastify": "5.0.0", "@prisma/client": "6.0.0" } }`,
  "prisma/schema.prisma": `model Price {\n  id     Int    @id\n  slug   String @unique\n  amount Int\n}\n`,
  "src/server.js": `import Fastify from "fastify";\nimport { PrismaClient } from "@prisma/client";\n\nconst SHOP = process.env.SHOP_URL;\nconst prisma = new PrismaClient();\nconst app = Fastify();\n\nasync function getPrice(req) {\n  await fetch(\`\${SHOP}/articles/\${req.params.slug}\`);\n  return prisma.price.findUnique({ where: { slug: req.params.slug }, select: { amount: true } });\n}\n\napp.get("/prices/:slug", getPrice);\napp.listen({ port: 3001 });\n`,
  ".pervidere/backends.json": `{ "backends": [{ "name": "shop-api", "git": "git@github.com:acme/shop-api.git", "answers": ["{SHOP}"] }] }\n`,
};
/** A server in Python: only its OpenAPI file says what it answers. */
export const SEARCH: Record<string, string> = {
  "app/main.py": `from fastapi import FastAPI\n\napp = FastAPI()\n\n@app.get("/similar/{slug}")\ndef similar(slug: str): ...\n`,
  "docs/openapi.yaml": `openapi: 3.1.0\ninfo: { title: Search, version: "1" }\npaths:\n  /similar/{slug}:\n    get:\n      summary: Articles like this one\n      responses:\n        "200":\n          content:\n            application/json:\n              schema: { type: array, items: { $ref: "#/components/schemas/Hit" } }\ncomponents:\n  schemas:\n    Hit:\n      type: object\n      required: [slug, score]\n      properties:\n        slug: { type: string }\n        score: { type: number }\n        author: { type: object, properties: { name: { type: string } } }\n`,
};
/** The same server written in Java (Spring, a Spring Data repository): read by its syntax. */
export const JAVA: Record<string, string> = {
  "pom.xml": `<project><artifactId>shop-java</artifactId></project>\n`,
  "src/main/java/shop/ArticleController.java": `package shop;\n\nimport org.springframework.web.bind.annotation.*;\n\n@RestController\n@RequestMapping("/articles")\npublic class ArticleController {\n  private final ArticleService articles;\n\n  public ArticleController(ArticleService articles) {\n    this.articles = articles;\n  }\n\n  @GetMapping("/{slug}")\n  public Article getArticle(@PathVariable String slug) {\n    return articles.find(slug);\n  }\n}\n`,
  "src/main/java/shop/ArticleService.java": `package shop;\n\nimport org.springframework.stereotype.Service;\n\n@Service\npublic class ArticleService {\n  private final ArticleRepository repository;\n\n  public ArticleService(ArticleRepository repository) {\n    this.repository = repository;\n  }\n\n  public Article find(String slug) {\n    return repository.findBySlug(slug);\n  }\n}\n`,
  "src/main/java/shop/ArticleRepository.java": `package shop;\n\nimport org.springframework.data.jpa.repository.JpaRepository;\n\npublic interface ArticleRepository extends JpaRepository<Article, Long> {\n  Article findBySlug(String slug);\n}\n`,
  "src/main/java/shop/Article.java": `package shop;\n\nimport jakarta.persistence.*;\n\n@Entity\npublic class Article {\n  @Id\n  private Long id;\n  private String slug;\n  private String title;\n}\n`,
};
