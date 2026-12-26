import { PrismaClient } from '@prisma/client';

// What the AI answered word for word is kept for "my data", and only read there.
const prisma = new PrismaClient({ omit: { receipt: { rawJson: true } } });

export default prisma;
