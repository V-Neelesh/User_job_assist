import type { NextFunction, Request, Response } from "express";
import multer from 'multer';

interface HttpError extends Error {
    status?: number;
}

const MAX_FILE_SIZE = 5 * 1024 * 1024;

const allowedTypes = new Map<string, string>([
    ['application/pdf', '.pdf'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
]);

function createHttpError(message: string, status: number): HttpError {
    const err: HttpError = new Error(message);
    err.status = status;
    return err;
}

const uploader = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1 },
    fileFilter(_req, file, callback) {
        const expectedExt = allowedTypes.get(file.mimetype);
        const matchesExt =
            expectedExt !== undefined &&
            file.originalname.toLowerCase().endsWith(expectedExt);

        if (!matchesExt) {
            callback(createHttpError('Only PDF and DOCX resumes are allowed', 400));
            return;
        }

        callback(null, true);
    },
});

export function uploadResume(req: Request, res: Response, next: NextFunction): void {
    uploader.single('resume')(req, res, (error: unknown) => {
        if (error) {
            if (error instanceof multer.MulterError && error.code !== 'LIMIT_FILE_SIZE') {
                (error as HttpError).status = 400;
            }
            next(error);
            return;
        }

        if (!req.file) {
            next(createHttpError('A resume file is required', 400));
            return;
        }

        next();
    });
}