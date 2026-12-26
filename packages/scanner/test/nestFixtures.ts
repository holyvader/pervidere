/** NestJS with TypeORM: golden snapshot, nest.test.ts and the viewer's served test. */
export const NEST_FILES: Record<string, string> = {
  "package.json": `{ "name": "nest-api", "dependencies": { "@nestjs/core": "11", "@nestjs/common": "11", "@nestjs/graphql": "13", "typeorm": "0.3" } }`,
  "src/main.ts": `import { NestFactory } from "@nestjs/core";
import { VersioningType } from "@nestjs/common";
import { AppModule } from "./app.module";
import { LogInterceptor } from "./guards";
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api", { exclude: ["health"] });
  app.enableVersioning({ type: VersioningType.URI });
  app.useGlobalInterceptors(new LogInterceptor());
  await app.listen(3000);
}
bootstrap();
`,
  "src/app.module.ts": `import { MiddlewareConsumer, Module, NestModule, RequestMethod } from "@nestjs/common";
import { APP_GUARD, RouterModule } from "@nestjs/core";
import { AdminModule } from "./admin.module";
import { AuthGuard, TraceMiddleware } from "./guards";
import { HealthController } from "./health.controller";
import { PostsController } from "./posts/posts.controller";
import { PostsResolver } from "./posts/posts.resolver";
import { PostsService } from "./posts/posts.service";
import { PostsStore, SqlPostsStore } from "./posts/posts.store";
const guards = [{ provide: APP_GUARD, useClass: AuthGuard }];
@Module({
  imports: [AdminModule, RouterModule.register([{ path: "admin", module: AdminModule }])],
  controllers: [PostsController, HealthController],
  providers: [PostsService, PostsResolver, ...guards, { provide: PostsStore, useClass: SqlPostsStore }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TraceMiddleware).exclude("posts/old").forRoutes({ path: "posts", method: RequestMethod.POST }, HealthController);
  }
}
`,
  "src/admin.module.ts": `import { Controller, Delete, Module } from "@nestjs/common";
@Controller("users")
export class AdminController {
  @Delete(":id")
  remove() { return 1; }
}
@Module({ controllers: [AdminController] })
export class AdminModule {}
`,
  "src/guards.ts": `import { CanActivate, Injectable, NestInterceptor, NestMiddleware } from "@nestjs/common";
@Injectable()
export class AuthGuard implements CanActivate { canActivate() { return true; } describe() { return "auth"; } }
@Injectable()
export class OwnerGuard implements CanActivate { canActivate() { return true; } }
export class LogInterceptor implements NestInterceptor { intercept(_c, next) { return next.handle(); } }
export class TraceMiddleware implements NestMiddleware { use(req, res, next) { next(); } }
`,
  "src/health.controller.ts": `import { Controller, Get } from "@nestjs/common";\n@Controller()\nexport class HealthController {\n  @Get("health")\n  health() { return "ok"; }\n}\n`,
  "src/base.service.ts": `import { PostsStore } from "./posts/posts.store";\nexport class BaseService {\n  constructor(protected store: PostsStore) {}\n}\n`,
  "src/posts/posts.controller.ts": `import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { OwnerGuard } from "../guards";
import { PostsService } from "./posts.service";
@Controller({ path: "posts", version: "1" })
export class PostsController {
  constructor(private readonly posts: PostsService) {}
  @Get()
  findAll() { return this.posts.list(); }
  @Get(":id")
  findOne(@Param("id") id: string) { return this.posts.one(id); }
  @Post()
  create(@Body() dto: { title: string }) { return this.posts.create(dto); }
  @UseGuards(OwnerGuard)
  @Delete(":id")
  remove(@Param("id") id: string) { return this.posts.delete(id); }
  @UseGuards(OwnerGuard)
  @Patch(":id")
  update(@Param("id") id: string) { return this.posts.rename(id, "x"); }
}
`,
  "src/posts/posts.resolver.ts": `import { Args, Mutation, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { PostEntity } from "./post.entity";
import { PostsService } from "./posts.service";
@Resolver(() => PostEntity)
export class PostsResolver {
  constructor(private posts: PostsService) {}
  @Query(() => [PostEntity], { name: "allPosts" })
  posts_() { return this.posts.list(); }
  @Mutation(() => PostEntity)
  createPost(@Args("title") title: string) { return this.posts.create({ title }); }
  @ResolveField()
  author() { return null; }
}
`,
  "src/posts/posts.service.ts": `import { Injectable } from "@nestjs/common";
import { BaseService } from "../base.service";
@Injectable()
export class PostsService extends BaseService {
  list() { return this.store.list(); }
  one(id: string) { return this.store.one(id); }
  create(dto: { title: string }) { return this.store.create(dto); }
  delete(id: string) { return id; }
  rename(id: string, title: string) { return this.store.rename(id, title); }
}
`,
  "src/posts/posts.store.ts": `import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { PostEntity } from "./post.entity";
export abstract class PostsStore {
  abstract list(): unknown;
}
@Injectable()
export class SqlPostsStore implements PostsStore {
  constructor(@InjectRepository(PostEntity) private readonly posts: Repository<PostEntity>) {}
  list() { return this.posts.find({ select: { id: true, title: true, author: { name: true } }, order: { created: "DESC" } }); }
  one(id: string) { return this.posts.findOne({ where: { id }, relations: ["author"] }); }
  async create(dto: { title: string }) { return this.posts.save(this.posts.create({ title: dto.title })); }
  async rename(id: string, title: string) {
    const post = await this.posts.findOneBy({ id });
    post.title = title;
    post.edits++;
    return this.posts.save(post);
  }
  async search(q: string) {
    const qb = this.posts.createQueryBuilder("p").leftJoinAndSelect("p.author", "a").where("p.title LIKE :q", { q });
    qb.andWhere("a.name = :n", { n: q });
    const total = await qb.getCount();
    return [total, await qb.select(["p.id", "a"]).getMany()];
  }
  purge() { return this.posts.createQueryBuilder().delete().from(PostEntity).where("edits = 0").execute(); }
}
`,
  "src/posts/post.entity.ts": `import { Column, Entity, ManyToOne } from "typeorm";
import { Base } from "../base.entity";
import { UserEntity } from "../user.entity";
@Entity("posts")
export class PostEntity extends Base {
  @Column() title: string;
  @Column({ default: 0 }) edits: number;
  @ManyToOne(() => UserEntity, (u) => u.posts) author: UserEntity;
}
`,
  "src/base.entity.ts": `import { CreateDateColumn, PrimaryGeneratedColumn } from "typeorm";\nexport abstract class Base {\n  @PrimaryGeneratedColumn("uuid") id: string;\n  @CreateDateColumn() created: Date;\n}\n`,
  "src/user.entity.ts": `import { Column, Entity, OneToMany } from "typeorm";
import { Base } from "./base.entity";
import { PostEntity } from "./posts/post.entity";
@Entity()
export class UserEntity extends Base {
  @Column() name: string;
  @Column({ select: false }) password: string;
  @OneToMany(() => PostEntity, (p) => p.author) posts: PostEntity[];
}
`,
};
