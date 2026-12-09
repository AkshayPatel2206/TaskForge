
import dotenv from "dotenv";

dotenv.config({
    path: ".env.test",
    override: true,
});

if (!process.env.DATABASE_URL?.includes("/taskforge_test?")) {
    throw new Error("Tests must use the taskforge_test database");
}

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is missing from .env.test");
}
