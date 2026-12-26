/** A small shop in two repositories: its pages, and the server that answers them. */
export const WEB: Record<string, string> = {
  "package.json": `{ "name": "shop-web", "dependencies": { "react": "19.0.0", "react-router-dom": "7.0.0" } }`,
  "src/api.ts": `const API_URL = import.meta.env.VITE_API;\n\nexport async function get(path: string) {\n  const res = await fetch(\`\${API_URL}\${path}\`);\n  return res.json();\n}\n`,
  "src/Article.tsx": `import { useEffect, useState } from "react";\nimport { useParams } from "react-router-dom";\nimport { get } from "./api";\n\nexport function Article() {\n  const { slug, id } = useParams();\n  const [article, setArticle] = useState<{ title: string }>();\n  useEffect(() => {\n    get(\`/articles/\${slug}\`).then(setArticle);\n    get(\`/orders/\${id}\`);\n  }, [slug, id]);\n  return <h1>{article?.title}</h1>;\n}\n`,
  "src/router.tsx": `import { createBrowserRouter } from "react-router-dom";\nimport { Article } from "./Article";\n\nexport const router = createBrowserRouter([{ path: "/article/:slug", element: <Article /> }]);\n`,
};
export const API: Record<string, string> = {
  "package.json": `{ "name": "shop-api", "dependencies": { "express": "5.0.0", "@prisma/client": "6.0.0" } }`,
  "prisma/schema.prisma": `model Article {\n  id    Int    @id\n  slug  String @unique\n  title String\n  body  String\n}\n`,
  "src/db.js": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`,
  "src/articles.js": `import { prisma } from "./db.js";\n\nexport function findArticle(slug) {\n  return prisma.article.findUnique({ where: { slug }, select: { title: true, body: true } });\n}\n\nexport async function getArticle(req, res) {\n  res.json(await findArticle(req.params.slug));\n}\n`,
  "src/server.js": `import express from "express";\nimport { getArticle } from "./articles.js";\n\nconst app = express();\napp.get("/articles/:slug", getArticle);\napp.get("/v1/orders/:id", (req, res) => res.json({}));\napp.get("/v2/orders/:id", (req, res) => res.json({}));\napp.listen(3000);\n`,
};
