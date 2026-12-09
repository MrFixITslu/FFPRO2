import crypto from 'crypto';
import {encryptVaultFile,readVaultFile} from './vaultFileCrypto.js';
import {businessVaultScope,validatedVaultCategory,reserveOrganizationVaultQuota,nextBusinessFileVersion} from './vaultBusinessScope.js';
import { fileAccess, projectAccess, forbidden } from './fileAccess.js';
import { hasPostgres, realPool, readDB, writeDB } from './db.js';

const nowISO = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const validFileId = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

function sanitizeFileMetadata(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id || null,
    projectId: row.project_id || null,
    organizationId: row.vault_organization_id || null,
    category: row.vault_category || 'unclassified',
    version: row.vault_version || 1,
    previousFileId: row.vault_previous_file_id || null,
    fileName: row.file_name,
    fileType: row.file_type,
    fileSize: Number(row.file_size || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    downloadUrl: `/api/files/${row.id}/download`,
    viewUrl: `/api/files/${row.id}`,
  };
}

// ---------------------------------------------------------------------------
// Postgres-backed File Database Implementation
// ---------------------------------------------------------------------------
const pgFiles = {
  async getFileById(id) {
    const { rows } = await realPool.query(
      `SELECT id, user_id, project_id, file_name, file_type, file_size, file_data, storage_version, file_iv, file_auth_tag, vault_organization_id, vault_category, vault_version, vault_previous_file_id, created_at, updated_at
       FROM system_files 
       WHERE id = $1`,
      [id]
    );
    if (!rows[0]) return null;
    const row = rows[0];
    return {
      ...sanitizeFileMetadata(row),
      encryptedRow: row, // internal; decrypt only after access check
    };
  },

  async deleteFile(id, userId) {
    if (userId) {
      const { rowCount } = await realPool.query(
        'DELETE FROM system_files WHERE id = $1 AND (user_id = $2 OR user_id IS NULL)',
        [id, userId]
      );
      return rowCount > 0;
    }
    const { rowCount } = await realPool.query('DELETE FROM system_files WHERE id = $1', [id]);
    return rowCount > 0;
  },

  async listFilesByProject(projectId) {
    const { rows } = await realPool.query(
      `SELECT id, user_id, project_id, file_name, file_type, file_size, vault_organization_id, vault_category, vault_version, vault_previous_file_id, created_at, updated_at
       FROM system_files
       WHERE project_id = $1
       ORDER BY created_at DESC`,
      [projectId]
    );
    return rows.map(sanitizeFileMetadata);
  },

  async listFilesByUser(userId) {
    const { rows } = await realPool.query(
      `SELECT id, user_id, project_id, file_name, file_type, file_size, vault_organization_id, vault_category, vault_version, vault_previous_file_id, created_at, updated_at
       FROM system_files
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );
    return rows.map(sanitizeFileMetadata);
  }
};

// ---------------------------------------------------------------------------
// File-based / In-Memory JSON Fallback Implementation
// ---------------------------------------------------------------------------
const jsonFiles = {
  async saveFile({ id, userId, projectId, fileName, fileType, fileSize, buffer }) {
    const db = readDB();
    if (!db.system_files) db.system_files = [];

    const fileId = id || uuid();
    const now = nowISO();
    const base64Data = buffer ? buffer.toString('base64') : '';

    const existingIdx = db.system_files.findIndex(f => f.id === fileId);
    const fileRecord = {
      id: fileId,
      user_id: userId || null,
      project_id: projectId || null,
      file_name: fileName,
      file_type: fileType || 'application/octet-stream',
      file_size: Number(fileSize),
      file_data: base64Data,
      created_at: existingIdx >= 0 ? db.system_files[existingIdx].created_at : now,
      updated_at: now,
    };

    if (existingIdx >= 0) {
      db.system_files[existingIdx] = fileRecord;
    } else {
      db.system_files.push(fileRecord);
    }
    writeDB(db);
    return sanitizeFileMetadata(fileRecord);
  },

  async getFileById(id) {
    const db = readDB();
    const row = (db.system_files || []).find(f => f.id === id);
    if (!row) return null;
    return {
      ...sanitizeFileMetadata(row),
      fileData: row.file_data ? Buffer.from(row.file_data, 'base64') : Buffer.alloc(0),
    };
  },

  async deleteFile(id, userId) {
    const db = readDB();
    if (!db.system_files) return false;
    const initialLen = db.system_files.length;
    db.system_files = db.system_files.filter(f => {
      if (f.id !== id) return true;
      if (userId && f.user_id && f.user_id !== userId) return true;
      return false;
    });
    if (db.system_files.length !== initialLen) {
      writeDB(db);
      return true;
    }
    return false;
  },

  async listFilesByProject(projectId) {
    const db = readDB();
    return (db.system_files || [])
      .filter(f => f.project_id === projectId)
      .map(sanitizeFileMetadata)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  async listFilesByUser(userId) {
    const db = readDB();
    return (db.system_files || [])
      .filter(f => f.user_id === userId)
      .map(sanitizeFileMetadata)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
};

// Identity checks live here as well as on routes, so a forgotten route guard cannot expose bytes.
const implementation = () => (hasPostgres && realPool) ? pgFiles : jsonFiles;
export const filesDb = {
  async saveFile(args) {
    if (!args.userId || (args.projectId && !(await projectAccess(args.projectId,args.userId,true)))) throw forbidden();
    if (!args.buffer || args.buffer.length > 10*1024*1024) throw Object.assign(new Error('File too large'),{status:413});
    const maxBytes = Number(process.env.MAX_USER_FILE_BYTES || 250*1024*1024);
    if(!Number.isSafeInteger(maxBytes)||maxBytes<=0)throw Object.assign(new Error('File storage quota configuration invalid'),{status:503});
    if(!realPool && (args.projectId || process.env.NODE_ENV==='production'))throw Object.assign(new Error('Project vault requires PostgreSQL'),{status:503});
    if(realPool) {
      const client=await realPool.connect();
      try {
        await client.query('BEGIN');
        const scope=await businessVaultScope(client,args.projectId,args.userId,{write:true,lock:true});
        const version=scope?await nextBusinessFileVersion(client,{scope,projectId:args.projectId,previousFileId:args.id,category:args.category}):{version:1,previousFileId:null,category:validatedVaultCategory(args.category)};
        if(scope)await reserveOrganizationVaultQuota(client,scope,args.buffer.length);
        else {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`files:${args.userId}`]);
          const used=Number((await client.query('SELECT COALESCE(SUM(file_size),0) AS bytes FROM system_files WHERE user_id=$1',[args.userId])).rows[0].bytes);
          if(!Number.isSafeInteger(used)||used<0||used+args.buffer.length>maxBytes) throw Object.assign(new Error('File storage quota exceeded'),{status:413,publicMessage:'Your file storage quota is full.'});
        }
        const id=crypto.randomUUID();
        const encoded=encryptVaultFile({id,project_id:args.projectId??null,file_name:args.fileName,file_type:args.fileType,file_size:args.buffer.length},args.buffer);
        const row=(await client.query(`INSERT INTO system_files (id,user_id,project_id,file_name,file_type,file_size,file_data,storage_version,file_iv,file_auth_tag,vault_organization_id,vault_uploaded_by,vault_category,vault_version,vault_previous_file_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id,user_id,project_id,file_name,file_type,file_size,vault_organization_id,vault_category,vault_version,vault_previous_file_id,created_at,updated_at`,[id,scope?null:args.userId,args.projectId,args.fileName,args.fileType,args.buffer.length,encoded.file_data,encoded.storage_version,encoded.file_iv,encoded.file_auth_tag,scope?.organizationId??null,scope?args.userId:null,version.category,version.version,version.previousFileId])).rows[0];
        await client.query('COMMIT');return sanitizeFileMetadata(row);
      }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
    }
    const used=(readDB().system_files||[]).filter(f=>f.user_id===args.userId).reduce((n,f)=>n+Number(f.file_size),0);
    if(used+args.buffer.length>maxBytes) throw Object.assign(new Error('File storage quota exceeded'),{status:413});
    return jsonFiles.saveFile({...args,id:undefined,fileSize:args.buffer.length});
  },
  async getFileById(id,userId) {
    if(!userId) throw forbidden();
    if(!validFileId(id)) return null;
    const file=await implementation().getFileById(id);
    if(!(await fileAccess(file,userId)))return null;
    if(!file.encryptedRow)return file;
    const {encryptedRow,...metadata}=file;
    return {...metadata,fileData:readVaultFile(encryptedRow)};
  },
  async deleteFile(id,userId) {
    if(!userId) throw forbidden();
    if(!validFileId(id)) return false;
    const file=await implementation().getFileById(id);
    if(!(await fileAccess(file,userId,true))) return false;
    // Business documents are retained until an audited archive/purge workflow is approved.
    if(realPool&&await businessVaultScope(realPool,file.projectId,userId,{write:true}))
      throw Object.assign(new Error('Business vault retention prevents permanent deletion'),{status:409,publicMessage:'Business documents are retained. Permanent deletion is not available.'});
    // Personal files retain existing deletion behaviour.
    if(realPool) return (await realPool.query('DELETE FROM system_files WHERE id=$1',[id])).rowCount>0;
    const db=readDB();db.system_files=(db.system_files||[]).filter(f=>f.id!==id);writeDB(db);return true;
  },
  async listFilesByProject(projectId,userId) {
    if(!(await projectAccess(projectId,userId))) throw forbidden();
    const files=await implementation().listFilesByProject(projectId);
    const allowed=await Promise.all(files.map(f=>fileAccess(f,userId)));
    return files.filter((_,i)=>allowed[i]);
  },
  async listFilesByUser(userId) {
    if(!userId) throw forbidden();
    return implementation().listFilesByUser(userId);
  },
};
