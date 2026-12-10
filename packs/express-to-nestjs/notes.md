# Express to NestJS (Strangler Pattern)

1. Install `@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `reflect-metadata`, and `rxjs`.
2. Mount legacy Express middleware/routers inside NestJS during transition.
3. Migrate one domain module at a time and verify HTTP status/body parity with `replayHttpExchanges`.
