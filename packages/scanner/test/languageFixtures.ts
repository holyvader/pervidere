/** Small backends in Java (Spring, JAX-RS), Kotlin (Spring, Ktor, Exposed) and C# (ASP.NET controllers, minimal APIs, EF Core): what test/languages.test.ts reads. */

export const SPRING_FILES: Record<string, string> = {
  "src/main/java/shop/Paths.java": `package shop;

public final class Paths {
  public static final String API = "/api";
  public static final String ORDERS = API + "/orders";
}
`,
  "src/main/java/shop/orders/OrderController.java": `package shop.orders;

import org.springframework.web.bind.annotation.*;
import shop.Paths;

@RestController
@RequestMapping(Paths.ORDERS)
public class OrderController {
  private final OrderService orders;

  public OrderController(OrderService orders) {
    this.orders = orders;
  }

  @GetMapping
  public List<Order> list() {
    return orders.all();
  }

  @GetMapping("/{id}")
  public Order one(@PathVariable Long id) {
    return this.orders.one(id);
  }

  @PostMapping(path = {"", "/new"})
  public Order create(@RequestBody Order order) {
    check(order);
    return orders.create(order);
  }

  @RequestMapping(value = "/{id}/cancel", method = RequestMethod.DELETE)
  public void cancel(@PathVariable Long id) {
    orders.cancel(id);
  }

  private void check(Order order) {
    order.getTotal();
  }
}
`,
  "src/main/java/shop/orders/OrderService.java": `package shop.orders;

public interface OrderService {
  List<Order> all();
  Order one(Long id);
  Order create(Order order);
  void cancel(Long id);
}
`,
  "src/main/java/shop/orders/DefaultOrderService.java": `package shop.orders;

import org.springframework.stereotype.Service;

@Service
public class DefaultOrderService implements OrderService {
  private final OrderRepository repository;
  private final Mailer mailer;

  public List<Order> all() {
    return repository.findAll();
  }

  public Order one(Long id) {
    return repository.findById(id).orElseThrow();
  }

  public Order create(Order order) {
    Order saved = repository.save(order);
    mailer.send(saved);
    return saved;
  }

  public void cancel(Long id) {
    repository.deleteByIdAndCustomerEmail(id, "x");
    unknown.thing(id);
  }
}
`,
  "src/main/java/shop/orders/Mailer.java": `package shop.orders;

public class Mailer {
  private final JdbcTemplate jdbc;

  public void send(Order order) {
    jdbc.update("insert into outbox values (?)", order.getTotal());
  }
}
`,
  "src/main/java/shop/orders/OrderRepository.java": `package shop.orders;

import org.springframework.data.jpa.repository.JpaRepository;

public interface OrderRepository extends JpaRepository<Order, Long> {
  void deleteByIdAndCustomerEmail(Long id, String email);
}
`,
  "src/main/java/shop/orders/Order.java": `package shop.orders;

import jakarta.persistence.*;

@Entity
@Table(name = "orders")
public class Order {
  @Id
  private Long id;
  private String customerEmail;
  @Column(name = "total_cents")
  private long total;
  @ManyToOne
  private Customer customer;
  @Transient
  private String note;

  public long getTotal() {
    return total;
  }
}
`,
  "src/main/java/shop/orders/Customer.java": `package shop.orders;

import jakarta.persistence.*;

@Entity
public class Customer {
  @Id
  private Long id;
  private String name;
}
`,
  // a client of another service: its addresses aren't this backend's
  "src/main/java/shop/stock/StockClient.java": `package shop.stock;

import org.springframework.web.bind.annotation.*;

@FeignClient("stock")
public interface StockClient {
  @GetMapping("/stock/{sku}")
  int left(@PathVariable String sku);
}
`,
  // an API written as an interface (a generated one), answered by the class that implements it
  "src/main/java/shop/stock/StockApi.java": `package shop.stock;

import org.springframework.web.bind.annotation.*;

@RequestMapping("/api/stock")
public interface StockApi {
  @GetMapping("/{sku}")
  int left(@PathVariable String sku);
}
`,
  "src/main/java/shop/stock/StockController.java": `package shop.stock;

@RestController
public class StockController implements StockApi {
  private final StockClient client;

  @Override
  public int left(String sku) {
    return client.left(sku);
  }
}
`,
  "src/main/java/shop/health/HealthResource.java": `package shop.health;

import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;

@Path("/health")
public class HealthResource {
  @GET
  public String up() {
    return "ok";
  }

  @GET
  @Path("/{part: [a-z]+}")
  public String part() {
    return "ok";
  }
}
`,
  "src/test/java/shop/orders/OrderControllerTest.java": `package shop.orders;

import org.springframework.web.bind.annotation.*;

@RestController
class FakeController {
  @GetMapping("/fake")
  String fake() { return ""; }
}
`,
};

export const KOTLIN_FILES: Record<string, string> = {
  "src/main/kotlin/app/Application.kt": `package app

import io.ktor.server.application.*
import io.ktor.server.routing.*

fun Application.module() {
    val notes = NoteService()
    routing {
        get("/health") { call.respondText("ok") }
        route("/api") {
            authenticate("jwt") {
                noteRoutes(notes)
            }
        }
    }
}
`,
  "src/main/kotlin/app/NoteRoutes.kt": `package app

import io.ktor.server.application.*
import io.ktor.server.routing.*

fun Route.noteRoutes(notes: NoteService) {
    route("/notes") {
        get {
            call.respond(notes.all())
        }
        get("/{id}") {
            val id = call.parameters["id"]
            call.respond(notes.one(id))
        }
        post {
            notes.add(call.receive<Note>())
            audit("added")
        }
        delete("/{id?}") { notes.remove(1) }
    }
}

fun audit(what: String) {
    println(what)
}
`,
  "src/main/kotlin/app/NoteService.kt": `package app

import org.jetbrains.exposed.sql.*

object Notes : Table("notes") {
    val id = long("id")
    val text = varchar("text", 200)
    val author = reference("author", Authors)
}

object Authors : Table() {
    val id = long("id")
    val name = varchar("name", 50)
}

class NoteService {
    fun all(): List<Note> = transaction { Notes.selectAll().map { toNote(it) } }

    fun one(id: String?): Note? = transaction { Notes.select { Notes.id eq 1 }.firstOrNull() }

    fun add(note: Note) {
        transaction { Notes.insert { it[text] = note.text } }
    }

    fun remove(id: Long) {
        Notes.deleteWhere { Notes.id eq id }
    }

    private fun toNote(row: ResultRow) = Note(row[Notes.text])
}

data class Note(val text: String)
`,
  "src/main/kotlin/app/web/TeamController.kt": `package app.web

import org.springframework.web.bind.annotation.*

@RestController
@RequestMapping("/api/teams")
class TeamController(private val teams: TeamRepository) {
    @GetMapping("/{id}")
    suspend fun one(@PathVariable id: Long): Team = teams.findById(id)

    @RequestMapping(value = ["/find"], method = [RequestMethod.POST])
    fun find(): List<Team> = teams.findByNameContaining("a")
}

interface TeamRepository : CoroutineCrudRepository<Team, Long> {
    fun findByNameContaining(name: String): List<Team>
}

@Table("teams")
data class Team(@Id val id: Long, val name: String)
`,
  // Ktor's client, not its server: `get("/x") { }` here asks, it doesn't answer
  "src/main/kotlin/app/Remote.kt": `package app

import io.ktor.client.*
import io.ktor.client.request.*

suspend fun rates(client: HttpClient) = client.get("/rates") { header("a", "b") }
`,
};

export const CSHARP_FILES: Record<string, string> = {
  "Api/Controllers/UsersController.cs": `using Microsoft.AspNetCore.Mvc;

namespace Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class UsersController : ControllerBase
{
    private readonly IUserService _users;

    public UsersController(IUserService users)
    {
        _users = users;
    }

    [HttpGet]
    public async Task<List<User>> List() => await _users.AllAsync();

    [HttpGet("{id:int}")]
    public async Task<User> Get(int id)
    {
        return await _users.FindAsync(id);
    }

    [HttpPost]
    [Route("invite")]
    public Task Invite(User user) => _users.AddAsync(user);

    [HttpDelete("~/admin/users/{id}")]
    public Task Remove(int id) => _users.RemoveAsync(id);
}
`,
  "Api/Services/UserService.cs": `namespace Api.Services;

public interface IUserService
{
    Task<List<User>> AllAsync();
    Task<User> FindAsync(int id);
    Task AddAsync(User user);
    Task RemoveAsync(int id);
}

public class UserService(AppDb db) : IUserService
{
    public Task<List<User>> AllAsync() => db.Users.ToListAsync();

    public async Task<User> FindAsync(int id)
    {
        return await db.Users.Where(u => u.Id == id).FirstAsync();
    }

    public async Task AddAsync(User user)
    {
        db.Users.Add(user);
        await db.SaveChangesAsync();
    }

    public async Task RemoveAsync(int id)
    {
        db.Users.Remove(await FindAsync(id));
    }
}
`,
  "Api/Data/AppDb.cs": `using Microsoft.EntityFrameworkCore;

namespace Api.Data;

public class AppDb : DbContext
{
    public DbSet<User> Users { get; set; }
    public DbSet<Team> Teams { get; set; }
}

public class User
{
    public int Id { get; set; }
    public string Name { get; set; }
    public Team Team { get; set; }
}

public class Team
{
    public int Id { get; set; }
    public List<User> Members { get; set; }
}
`,
  "Api/Program.cs": `var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.MapGet("/health", () => "ok");

var api = app.MapGroup("/api");
api.MapGet("/teams/{id:int}", async (int id, AppDb db) => await db.Teams.FindAsync(id));
api.MapPost("/teams", TeamHandlers.Create);
app.MapGroup("/v2").MapReports();

app.Run();
`,
  "Api/Reports.cs": `namespace Api;

public static class Reports
{
    public static void MapReports(this IEndpointRouteBuilder routes)
    {
        routes.MapGet("/reports/{*rest}", (IUserService users) => users.AllAsync());
    }
}

public static class TeamHandlers
{
    public static async Task Create(Team team, AppDb db)
    {
        db.Teams.Add(team);
    }
}
`,
  "Api.Tests/UsersControllerTests.cs": `[ApiController]
public class FakeController : ControllerBase
{
    [HttpGet("fake")]
    public string Fake() => "";
}
`,
};

/** C# as many teams write it: a controller that sends MediatR messages, and one repository class for every table. */
export const MEDIATR_FILES: Record<string, string> = {
  "Shop/Features/Orders/OrdersController.cs": `using MediatR;

namespace Shop.Features.Orders;

[ApiController]
[Route("orders")]
public class OrdersController(IMediator mediator) : ControllerBase
{
    [HttpGet("{id}")]
    public Task<Order> Get(int id) => mediator.Send(new Details.Query(id));

    [HttpPost]
    public Task Create(Create.Command command) => mediator.Send(command);

    [HttpDelete("{id}")]
    public Task Delete(int id) => mediator.Send(new Delete.Command(id));
}
`,
  "Shop/Features/Orders/Details.cs": `namespace Shop.Features.Orders;

public class Details
{
    public record Query(int Id) : IRequest<Order>;

    public class QueryHandler(IReadRepository<Order> orders) : IRequestHandler<Query, Order>
    {
        public async Task<Order> Handle(Query message, CancellationToken token)
        {
            return await orders.GetByIdAsync(message.Id, token);
        }
    }
}
`,
  "Shop/Features/Orders/Create.cs": `namespace Shop.Features.Orders;

public class Create
{
    public record Command(string Customer) : IRequest;

    public class Handler : IRequestHandler<Command>
    {
        private readonly IRepository<Order> _orders;
        private readonly IRepository<Basket> _baskets;
        private readonly IRepository<Draft> _drafts;

        public async Task Handle(Command message, CancellationToken token)
        {
            await _baskets.FirstOrDefaultAsync(token);
            await _orders.AddAsync(new Order(), token);
            _drafts.Clear();
        }
    }
}
`,
  "Shop/Features/Orders/Delete.cs": `namespace Shop.Features.Orders;

public class Delete
{
    public record Command(int Id) : IRequest;

    public class Handler(ShopDb db) : IRequestHandler<Command>
    {
        public async Task Handle(Command message, CancellationToken token)
        {
            db.Orders.Remove(await db.Orders.FindAsync(message.Id));
        }
    }
}
`,
  // the same names in another feature: a message goes to its own feature's handler
  "Shop/Features/Baskets/Delete.cs": `namespace Shop.Features.Baskets;

public class Delete
{
    public record Command(int Id) : IRequest;

    public class Handler(IRepository<Basket> baskets) : IRequestHandler<Command>
    {
        public Task Handle(Command message, CancellationToken token) => baskets.DeleteAsync(message.Id);
    }
}
`,
  "Shop/Data/ShopDb.cs": `namespace Shop.Data;

public class ShopDb : DbContext
{
    public DbSet<Order> Orders { get; set; }
    public DbSet<Basket> Baskets { get; set; }
}

public class Order
{
    public int Id { get; set; }
    public string Customer { get; set; }
}

public class Basket
{
    public int Id { get; set; }
}

// (in no set of the context: not a table the code tells)
public class Draft
{
    public int Id { get; set; }
}
`,
};
